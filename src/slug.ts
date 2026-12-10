// GitHub's heading slugs (SPEC §3.5), so that an anchor link that works on GitHub works here:
// lowercase, drop every character other than letters, marks, numbers, _, -, and space, then turn
// each space into -. A repeated slug gets -1, -2, and so on, as github-slugger numbers them.

const DROPPED = /[^\p{L}\p{M}\p{N}_\- ]/gu;

/**
 * A slugger for one document. Each call slugs the text content of the next heading, numbering
 * any slug the document has already used.
 */
export function slugger(): (text: string) => string {
  const occurrences = new Map<string, number>();
  return (text) => {
    const base = text.toLowerCase().replace(DROPPED, '').replaceAll(' ', '-');
    let slug = base;
    while (occurrences.has(slug)) {
      const count = occurrences.get(base)! + 1;
      occurrences.set(base, count);
      slug = `${base}-${count}`;
    }
    occurrences.set(slug, 0);
    return slug;
  };
}
