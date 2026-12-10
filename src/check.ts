// Post-build checks (SPEC §3.5) on the emitted HTML; any problem fails the build. A minimal tag
// scanner stands in for an HTML parser, since the output is ours and well-formed. A tag the
// scanner can't read is itself a problem, so the checks fail closed. Implemented so far:
//   2. lang="en", exactly one <h1>, a non-empty <title> unique across pages, a meta
//      description, and a canonical link;
//   3. no <script>, <iframe>, <form>, or <object>, and no on*= or style= attributes.
// Items 1 (internal links), 4 (images), 5 (same-origin resources), and 6 (vendor hashes) come
// with later slices.

type Tag = { name: string; attrs: Map<string, string>; end: number };

/** A start tag: its name, then its attributes, where a quoted value may contain ">". */
const START_TAG = /<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/** Wherever a start tag begins, whether or not START_TAG can read it. */
const TAG_OPEN = /<[a-z]/gi;
const FORBIDDEN_ELEMENT = /<(script|iframe|form|object)\b/gi;

/**
 * Checks every page, given as its path under the output directory → its HTML. Returns the
 * problems found, each starting with the page's path; an empty list means the site passes.
 */
export function checkPages(pages: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  const titleOwners = new Map<string, string>();

  for (const [path, page] of pages) {
    const report = (problem: string) => problems.push(`${path}: ${problem}`);
    const tags = scan(page);
    const find = (name: string) => tags.filter((tag) => tag.name === name);

    if (tags.length !== (page.match(TAG_OPEN) ?? []).length) {
      report('has a malformed tag that the checks cannot read');
    }

    // 2. Page structure.
    if (find('html')[0]?.attrs.get('lang') !== 'en') report('<html> must have lang="en"');
    const h1s = find('h1').length;
    if (h1s !== 1) report(`must have exactly one <h1>, not ${h1s}`);
    const title = titleText(page, find('title')[0]);
    if (!title?.trim()) {
      report('must have a non-empty <title>');
    } else if (titleOwners.has(title)) {
      report(`<title> ${JSON.stringify(title)} is also the title of ${titleOwners.get(title)}`);
    } else {
      titleOwners.set(title, path);
    }
    const metas = find('meta');
    if (
      !metas.some(
        (tag) => tag.attrs.get('name') === 'description' && tag.attrs.get('content')?.trim(),
      )
    ) {
      report('must have a meta description');
    }
    const links = find('link');
    if (!links.some((tag) => tag.attrs.get('rel') === 'canonical' && tag.attrs.get('href'))) {
      report('must have a canonical link');
    }

    // 3. Nothing that runs script or needs 'unsafe-inline'.
    const forbidden = new Set(
      [...page.matchAll(FORBIDDEN_ELEMENT)].map((match) => match[1]!.toLowerCase()),
    );
    for (const element of forbidden) report(`must not contain <${element}>`);
    for (const tag of tags) {
      for (const attr of tag.attrs.keys()) {
        if (attr.startsWith('on') || attr === 'style') {
          report(`<${tag.name}> has a forbidden ${attr}= attribute`);
        }
      }
    }
  }
  return problems;
}

/** The page's start tags, in order, with tag and attribute names lowercased. */
function scan(page: string): Tag[] {
  return [...page.matchAll(START_TAG)].map((match) => ({
    name: match[1]!.toLowerCase(),
    attrs: new Map(
      [...(match[2] ?? '').matchAll(ATTRIBUTE)].map((attr) => [
        attr[1]!.toLowerCase(),
        attr[2] ?? attr[3] ?? attr[4] ?? '',
      ]),
    ),
    end: match.index + match[0].length,
  }));
}

/** The raw text between `<title>` and `</title>`, if both are there. */
function titleText(page: string, tag: Tag | undefined): string | undefined {
  if (tag === undefined) return undefined;
  const close = page.toLowerCase().indexOf('</title>', tag.end);
  return close === -1 ? undefined : page.slice(tag.end, close);
}
