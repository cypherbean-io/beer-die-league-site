// Post-build checks (SPEC §3.5); any problem fails the build. A minimal tag scanner stands in for
// an HTML parser, since the output is ours and well-formed. A tag or attribute value the scanner
// can't read is itself a problem, so the checks fail closed. Each page (*.html):
//   1. every internal href (/… or #…) resolves to an emitted file, and its fragment, if any, to
//      an id on that page; ids are unique on a page;
//   2. lang="en", exactly one <h1>, a non-empty <title> unique across pages, a meta
//      description, and a canonical link;
//   3. no <script>, <iframe>, <form>, or <object>, and no on*= or style= attributes;
//   4. every <img> has a non-empty alt, and a width and height in whole pixels;
//   5. every resource URL (src, srcset, an href on anything but <a>, url() and @import in CSS)
//      is same-origin;
//   6. vendor/'s files match the SHA-256 values in vendor/app.lock.json (checkVendor).
// SVG and XML can run script when opened, so they are held to 3 and 5 as well, and stylesheets to
// 5. Any other file must be of a type that can't run script, or it is a problem too.
import { createHash } from 'node:crypto';

type Tag = {
  name: string;
  /** Attribute names, lowercased, → values with their character references decoded. */
  attrs: Map<string, string>;
  /** Whether a value holds a character reference that decodeReferences can't read. */
  unreadable: boolean;
  /** Attribute names given more than once: browsers keep the first, attrs the last. */
  repeated: string[];
  end: number;
};

/** A start tag: its name, then its attributes, where a quoted value may contain ">". */
const START_TAG = /<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/** Wherever a start tag begins, whether or not START_TAG can read it. */
const TAG_OPEN = /<[a-z]/gi;
const FORBIDDEN_ELEMENT = /<(script|iframe|form|object)\b/gi;
/** The references html`…` and markdown-it emit, plus numeric ones. Any other & is unreadable. */
const CHARACTER_REFERENCE = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot));/g;
const NAMED_REFERENCES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"' };
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** The only schemes an href may use, and only <a> may point off-site with them (item 5). */
const HREF_SCHEMES = new Set(['https', 'http', 'mailto']);
/** Two leading slashes, either way round, which browsers read as a host. */
const PROTOCOL_RELATIVE = /^[/\\]{2}/;
/** A base for resolving a page's internal hrefs; only its path is used. */
const SITE_BASE = 'https://site.invalid/';
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()\s]*))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;
/** A valid width or height for an <img>: a positive whole number of CSS pixels. */
const PIXELS = /^[1-9][0-9]*$/;
/** The markup types that the tag scanner reads, by extension: pages, then SVG and XML. */
const MARKUP = new Set(['.html', '.svg', '.xml']);
/** The types that the checks needn't read, since a browser never runs script from them. */
const INERT = new Set(['.ttf', '.png', '.txt']);

/**
 * Checks the site's output, given as each file's path under the output directory → its
 * contents, as text or bytes. Pages (*.html) get every check; SVG and XML get items 3 and 5;
 * stylesheets (*.css) get item 5; fonts, PNGs, and text files only count as link targets; and
 * any other type of file is a problem. Returns the problems found, each starting with the file's
 * path; an empty list means the site passes.
 */
export function checkSite(
  files: ReadonlyMap<string, string | Uint8Array>,
  siteOrigin: string,
): string[] {
  const problems: string[] = [];
  const text = (content: string | Uint8Array) =>
    typeof content === 'string' ? content : new TextDecoder().decode(content);
  const pages = new Map<string, Tag[]>();
  for (const [path, content] of files) {
    if (extension(path) === '.html') pages.set(path, scan(text(content)));
  }
  const ids = new Map([...pages].map(([path, tags]) => [path, idsOf(tags)]));
  const titleOwners = new Map<string, string>();

  for (const [path, content] of files) {
    const report = (problem: string) => problems.push(`${path}: ${problem}`);
    const type = extension(path);
    if (type === '.css') {
      checkStylesheet(text(content), siteOrigin, report);
      continue;
    }
    if (!MARKUP.has(type)) {
      if (!INERT.has(type)) {
        report(
          `is a type of file (${type || 'no extension'}) that the checks neither scan nor know ` +
            'to be unable to run script',
        );
      }
      continue;
    }
    const markup = text(content);
    const tags = pages.get(path) ?? scan(markup);
    const find = (name: string) => tags.filter((tag) => tag.name === name);

    if (tags.length !== (markup.match(TAG_OPEN) ?? []).length) {
      report('has a malformed tag that the checks cannot read');
    }
    for (const tag of tags) {
      if (tag.unreadable) report(`<${tag.name}> has a character reference the checks cannot read`);
      for (const attr of tag.repeated) report(`<${tag.name}> has more than one ${attr}= attribute`);
    }

    if (type === '.html') {
      // 1. Internal links, and the ids they point at.
      const seen = new Set<string>();
      for (const id of tags.flatMap((tag) => tag.attrs.get('id') ?? [])) {
        if (seen.has(id)) report(`id ${JSON.stringify(id)} is used more than once`);
        seen.add(id);
      }
      for (const tag of tags) {
        const href = tag.attrs.get('href');
        if (href !== undefined) checkHref(href, path, files, ids, report);
      }

      // 2. Page structure.
      if (find('html')[0]?.attrs.get('lang') !== 'en') report('<html> must have lang="en"');
      const h1s = find('h1').length;
      if (h1s !== 1) report(`must have exactly one <h1>, not ${h1s}`);
      const title = titleText(markup, find('title')[0]);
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
    }

    // 3. Nothing that runs script or needs 'unsafe-inline'.
    const forbidden = new Set(
      [...markup.matchAll(FORBIDDEN_ELEMENT)].map((match) => match[1]!.toLowerCase()),
    );
    for (const element of forbidden) report(`must not contain <${element}>`);
    for (const tag of tags) {
      for (const attr of tag.attrs.keys()) {
        if (attr.startsWith('on') || attr === 'style') {
          report(`<${tag.name}> has a forbidden ${attr}= attribute`);
        }
      }
    }

    // 4. Images that say what they show, and keep their space while they load.
    for (const tag of type === '.html' ? find('img') : []) {
      const img = `<img> ${JSON.stringify(tag.attrs.get('src') ?? '')}`;
      if (!tag.attrs.get('alt')?.trim()) report(`${img} must have a non-empty alt=`);
      for (const attr of ['width', 'height']) {
        if (!PIXELS.test(tag.attrs.get(attr) ?? '')) {
          report(`${img} must have a ${attr}= of a whole number of pixels`);
        }
      }
    }

    // 5. Only <a> may point off-site.
    for (const tag of tags) {
      for (const [attr, url] of resourceUrls(tag)) {
        if (!isSameOrigin(url, siteOrigin)) {
          report(`<${tag.name}> ${attr} ${JSON.stringify(url)} is not same-origin`);
        }
      }
    }
  }
  return problems;
}

/** A file's extension, lowercased with its dot, such as .html; '' if it has none. */
function extension(path: string): string {
  return /\.[^./]+$/.exec(path)?.[0].toLowerCase() ?? '';
}

/**
 * 1. Checks one href on the page at `from`. An absolute URL must be https:, http:, or mailto:,
 * and whether it may leave the site is item 5's concern. Anything else must be internal, start
 * with / or #, and resolve to an emitted file and an id on it.
 */
function checkHref(
  href: string,
  from: string,
  files: ReadonlyMap<string, unknown>,
  ids: ReadonlyMap<string, ReadonlySet<string>>,
  report: (problem: string) => void,
): void {
  const quoted = JSON.stringify(href);
  const scheme = SCHEME.exec(href)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (!HREF_SCHEMES.has(scheme)) report(`href ${quoted} has a ${scheme}: URL`);
    return;
  }
  if (PROTOCOL_RELATIVE.test(href)) return report(`href ${quoted} is protocol-relative`);
  if (!href.startsWith('/') && !href.startsWith('#')) {
    return report(`href ${quoted} must start with / or #, or be an absolute URL`);
  }
  const url = URL.parse(href, `${SITE_BASE}${from}`);
  if (url === null) return report(`href ${quoted} is not a valid URL`);
  let file = decodePercent(url.pathname.slice(1));
  if (file === undefined) return report(`href ${quoted} has a malformed percent-encoding`);
  if (file === '' || file.endsWith('/')) file += 'index.html';
  if (!files.has(file)) return report(`href ${quoted} is not an emitted file`);

  const fragment = url.hash.slice(1);
  const targets = ids.get(file);
  if (fragment === '' || targets?.has(fragment) || targets?.has(decodePercent(fragment) ?? '')) {
    return;
  }
  report(
    `href ${quoted}: ${file} has no id ${JSON.stringify(decodePercent(fragment) ?? fragment)}`,
  );
}

/** 5. The URLs a tag makes the browser load: src, srcset, and href or xlink:href on all but <a>. */
function resourceUrls(tag: Tag): [attr: string, url: string][] {
  const urls: [string, string][] = [];
  for (const [attr, value] of tag.attrs) {
    const link = attr === 'href' || attr === 'xlink:href';
    if (attr === 'src' || (link && tag.name !== 'a')) urls.push([attr, value]);
    if (attr === 'srcset') {
      for (const candidate of value.split(',')) {
        const url = candidate.trim().split(/\s+/)[0];
        if (url) urls.push([attr, url]);
      }
    }
  }
  return urls;
}

/** 5. Every url() and @import in a stylesheet must be same-origin. */
function checkStylesheet(css: string, siteOrigin: string, report: (problem: string) => void) {
  const urls = [...css.matchAll(CSS_URL), ...css.matchAll(CSS_IMPORT)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? '',
  );
  for (const url of urls) {
    if (url.includes('\\')) {
      report(`url ${JSON.stringify(url)} has a CSS escape that the checks cannot read`);
    } else if (!isSameOrigin(url, siteOrigin)) {
      report(`url ${JSON.stringify(url)} is not same-origin`);
    }
  }
}

function isSameOrigin(url: string, siteOrigin: string): boolean {
  return URL.parse(url, `${siteOrigin}/`)?.origin === siteOrigin;
}

function idsOf(tags: Tag[]): Set<string> {
  return new Set(tags.flatMap((tag) => tag.attrs.get('id') ?? []));
}

function decodePercent(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/** The page's start tags, in order, with tag and attribute names lowercased. */
function scan(page: string): Tag[] {
  return [...page.matchAll(START_TAG)].map((match) => {
    let unreadable = false;
    const repeated: string[] = [];
    const attrs = new Map<string, string>();
    for (const attr of (match[2] ?? '').matchAll(ATTRIBUTE)) {
      const name = attr[1]!.toLowerCase();
      const raw = attr[2] ?? attr[3] ?? attr[4] ?? '';
      if (raw.replace(CHARACTER_REFERENCE, '').includes('&')) unreadable = true;
      if (attrs.has(name)) repeated.push(name);
      attrs.set(name, decodeReferences(raw));
    }
    const end = match.index + match[0].length;
    return { name: match[1]!.toLowerCase(), attrs, unreadable, repeated, end };
  });
}

/** `value` with its character references decoded, as a browser would. */
function decodeReferences(value: string): string {
  return value.replace(CHARACTER_REFERENCE, (_, decimal, hex, name: string | undefined) => {
    if (name !== undefined) return NAMED_REFERENCES[name] ?? '';
    const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
    const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return valid ? String.fromCodePoint(code) : '�';
  });
}

/** The raw text between `<title>` and `</title>`, if both are there. */
function titleText(page: string, tag: Tag | undefined): string | undefined {
  if (tag === undefined) return undefined;
  const close = page.toLowerCase().indexOf('</title>', tag.end);
  return close === -1 ? undefined : page.slice(tag.end, close);
}

// 6. vendor/ against its lock.

/** vendor/app.lock.json, which `npm run sync` writes (SPEC §3.6). */
export type AppLock = {
  /** The app's repository, which must be site.config.ts's appRepo. */
  appRepo: string;
  /** The app commit the files came from. */
  sha: string;
  /** That commit's committer date, in ISO 8601 with its offset. */
  commitDate: string;
  /** Each file's path under vendor/ → its hash and size. */
  files: Record<string, LockEntry>;
};
export type LockEntry = { sha256: string; bytes: number; width?: number; height?: number };
export type VendorCheck = { ok: true; lock: AppLock } | { ok: false; problems: string[] };

export const LOCK_FILE = 'app.lock.json';
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * 6. Checks vendor/, given as each file's path under it → its bytes, against the lock among
 * them, so that a hand edit fails the build. Returns the lock if every file matches it.
 */
export function checkVendor(files: ReadonlyMap<string, Uint8Array>, appRepo: string): VendorCheck {
  const lockBytes = files.get(LOCK_FILE);
  if (lockBytes === undefined) return { ok: false, problems: [`vendor/${LOCK_FILE} is missing`] };
  const lock = parseLock(lockBytes);
  if (typeof lock === 'string') return { ok: false, problems: [`vendor/${LOCK_FILE}: ${lock}`] };

  const problems: string[] = [];
  if (lock.appRepo !== appRepo) {
    problems.push(
      `vendor/${LOCK_FILE}: appRepo ${JSON.stringify(lock.appRepo)} is not site.config.ts's ` +
        JSON.stringify(appRepo),
    );
  }
  for (const [path, entry] of Object.entries(lock.files)) {
    const bytes = files.get(path);
    if (bytes === undefined) {
      problems.push(`vendor/${path}: is missing`);
    } else if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) {
      problems.push(`vendor/${path}: does not match its SHA-256 in vendor/${LOCK_FILE}`);
    }
  }
  for (const path of files.keys()) {
    if (path !== LOCK_FILE && !Object.hasOwn(lock.files, path)) {
      problems.push(`vendor/${path}: is not in vendor/${LOCK_FILE}`);
    }
  }
  return problems.length === 0 ? { ok: true, lock } : { ok: false, problems };
}

/** The lock, or a problem with its shape that names the field. */
function parseLock(bytes: Uint8Array): AppLock | string {
  let lock: unknown;
  try {
    lock = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return 'is not valid JSON';
  }
  if (!isRecord(lock)) return 'must be a JSON object';
  const unknown = Object.keys(lock).find(
    (key) => !['appRepo', 'sha', 'commitDate', 'files'].includes(key),
  );
  if (unknown !== undefined) return `${unknown} is not a known field`;
  if (typeof lock.appRepo !== 'string') return 'appRepo must be a string';
  if (typeof lock.sha !== 'string' || !COMMIT_SHA.test(lock.sha)) {
    return 'sha must be a full 40-character hex commit id';
  }
  if (typeof lock.commitDate !== 'string' || !ISO_DATE.test(lock.commitDate)) {
    return 'commitDate must be an ISO 8601 date and time with an offset';
  }
  if (!isRecord(lock.files)) return 'files must be an object';
  for (const [path, entry] of Object.entries(lock.files)) {
    if (!isLockEntry(entry)) {
      return `files[${JSON.stringify(path)}] must be { sha256, bytes }, plus width and height for an image`;
    }
  }
  return lock as AppLock;
}

function isLockEntry(entry: unknown): entry is LockEntry {
  if (!isRecord(entry)) return false;
  const { sha256, bytes, width, height, ...rest } = entry;
  const dimension = (value: unknown) =>
    value === undefined || (Number.isSafeInteger(value) && (value as number) > 0);
  return (
    typeof sha256 === 'string' &&
    SHA256.test(sha256) &&
    Number.isSafeInteger(bytes) &&
    (bytes as number) >= 0 &&
    dimension(width) &&
    dimension(height) &&
    Object.keys(rest).length === 0
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
