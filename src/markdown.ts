// Renders a vendored doc (SPEC §3.5). The docs are untrusted input: markdown-it runs with raw HTML
// off and its default validateLink, which turns javascript:, vbscript:, file:, and non-image data:
// links into text. On top of that, one core rule:
// - gives every heading GitHub's id for it, so anchor links written for GitHub work here;
// - turns table alignment into class="align-…", since the CSP blocks style attributes;
// - rewrites each link through links.ts, and refuses every image for now.
// What the docs get wrong comes back as problems, which fail the build.
import MarkdownIt, { type StateCore, type Token } from 'markdown-it';
import { fromMarkdown, html, type SafeHtml } from './html.ts';
import { rewriteHref, type LinkContext } from './links.ts';
import { slugger } from './slug.ts';

export type RenderedDoc = {
  /** The text of the doc's # h1, for the page's <title>. */
  title: string;
  /** The doc's # h1, rendered, which becomes the page's <h1>. */
  heading: SafeHtml;
  /** Everything after the # h1, rendered. */
  body: SafeHtml;
  /** What is wrong with the doc. Any problem fails the build. */
  problems: string[];
};

type Env = { context: LinkContext; problems: string[] };

const ALIGNMENT = /^text-align:(left|center|right)$/;

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.core.ruler.push('site_rules', (state: StateCore) => {
  const env = state.env as Env;
  const slug = slugger();
  state.tokens.forEach((token, i) => {
    if (token.type === 'heading_open') {
      const id = slug(textContent(state.tokens[i + 1]));
      if (id !== '') token.attrSet('id', id);
    } else if (token.type === 'th_open' || token.type === 'td_open') {
      // markdown-it's only style; anything else stays, so check.ts fails the build on it.
      const align = ALIGNMENT.exec(String(token.attrGet('style') ?? ''))?.[1];
      if (align !== undefined) {
        token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null;
        token.attrJoin('class', `align-${align}`);
      }
    } else if (token.type === 'inline') {
      for (const child of token.children ?? []) {
        if (child.type === 'link_open') {
          const result = rewriteHref(String(child.attrGet('href') ?? ''), env.context);
          if ('problem' in result) env.problems.push(result.problem);
          else child.attrSet('href', result.href);
        } else if (child.type === 'image') {
          // SPEC §3.5 lets a doc show the synced screenshots. The docs show none yet, so until
          // one does, every image is refused.
          env.problems.push(
            `image ${JSON.stringify(child.attrGet('src'))}: a doc may not show images yet, ` +
              'not even a synced screenshot',
          );
        }
      }
    }
  });
});

/** Renders `source`, one of the app's docs/*.md, which must start with its # h1. */
export function renderDoc(source: string, context: LinkContext): RenderedDoc {
  const env: Env = { context, problems: [] };
  const tokens = md.parse(source, env);
  const [open, inline] = tokens;
  const isH1 = open?.type === 'heading_open' && open.tag === 'h1';
  const title = isH1 ? textContent(inline).replace(/\s+/g, ' ').trim() : '';
  if (title === '') {
    return {
      title,
      heading: html``,
      body: render(tokens, env),
      problems: ['must start with a # heading, which titles the page', ...env.problems],
    };
  }
  return {
    title,
    heading: render(tokens.slice(0, 3), env),
    body: render(tokens.slice(3), env),
    problems: env.problems,
  };
}

function render(tokens: Token[], env: Env): SafeHtml {
  return fromMarkdown(md.renderer.render(tokens, md.options, env));
}

/** A heading's text as GitHub's slugger sees it: its text and code, without markup. */
function textContent(inline: Token | undefined): string {
  return (inline?.children ?? [])
    .map((child) => {
      if (child.type === 'text' || child.type === 'code_inline') return child.content;
      if (child.type === 'softbreak' || child.type === 'hardbreak') return '\n';
      return '';
    })
    .join('');
}
