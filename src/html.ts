// The XSS boundary (SPEC §3.5). Every value interpolated into html`…` is HTML-escaped unless it is
// SafeHtml, and only html`…` creates SafeHtml. Escaping & < > " ' makes a value safe as text and
// inside a quoted attribute alike. It does not make a URL safe to use in href or src.

let minting = false;

/** Markup that is safe to emit as is. Only html`…` creates it; `new SafeHtml` elsewhere throws. */
export class SafeHtml {
  readonly #markup: string;

  constructor(markup: string) {
    if (!minting) throw new TypeError('SafeHtml is created only by html`…`');
    this.#markup = markup;
  }

  toString(): string {
    return this.#markup;
  }
}

/**
 * Builds markup from a template. Interpolated values render as follows:
 * - a string is escaped;
 * - SafeHtml passes through untouched;
 * - a finite number is its decimal text;
 * - null, undefined, and false render nothing, so `${cond && html`…`}` works;
 * - an array renders each item by these rules, in order.
 * Anything else throws rather than rendering as "true" or "[object Object]".
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let markup = strings[0] ?? '';
  values.forEach((value, i) => {
    markup += render(value) + (strings[i + 1] ?? '');
  });
  minting = true;
  try {
    return new SafeHtml(markup);
  } finally {
    minting = false;
  }
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function render(value: unknown): string {
  if (value instanceof SafeHtml) return value.toString();
  if (typeof value === 'string') return value.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? '');
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (value === null || value === undefined || value === false) return '';
  if (Array.isArray(value)) return value.map(render).join('');
  throw new TypeError(`html\`…\` cannot interpolate a ${typeof value}: ${String(value)}`);
}
