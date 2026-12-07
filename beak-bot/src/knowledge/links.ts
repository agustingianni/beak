import { info } from '../logging/index.js';

// A bot with knowledge may only send links that the docs or its instructions
// contain. gpt-oss misspells rare names when it copies a link: in 120 answers
// that used honk's issues link it wrote "github.com/agustiani/..." or
// "github.com/agustangianni/..." 12 times, whatever the repetition penalty.
// A prompt rule cannot make that reliable, so the reply is checked in code.
//
//   known exactly                     -> kept
//   known after dropping #part, ?part -> the known link
//   close to one known link           -> that link
//   anything else                     -> removed
//
// "Close" is an edit distance of at most a fifth of the known link's length.
// A misspelled owner name is 1 to 4 edits from the real link, and a link cut
// off in the middle is 10 or more, so the cut one goes rather than turning
// into a guess.

const URL = /https?:\/\/[^\s<>"'`]+/g;
// Sentence punctuation that is not part of a link: "see https://x/." ends in ".".
const TRAILING = /[.,;:!?)\]]+$/;

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return previous[b.length]!;
}

export class LinkCheck {
  private known: Set<string>;

  // `sources` are texts to collect the known links from: the docs and the
  // instructions.
  constructor(sources: string[]) {
    this.known = new Set(
      sources.flatMap((text) => [...text.matchAll(URL)].map((m) => m[0].replace(TRAILING, '')))
    );
  }

  get size(): number {
    return this.known.size;
  }

  // The link to send instead of `url`, or undefined to drop it.
  private resolve(url: string): string | undefined {
    if (this.known.has(url)) return url;

    const base = url.replace(/[#?].*$/, '');
    for (const candidate of [base, `${base}/`, base.replace(/\/$/, '')]) {
      if (this.known.has(candidate)) return candidate;
    }

    let best: string | undefined;
    let bestDistance = Infinity;
    for (const known of this.known) {
      const d = distance(base, known);
      if (d < bestDistance) {
        best = known;
        bestDistance = d;
      }
    }
    return best !== undefined && bestDistance <= best.length / 5 ? best : undefined;
  }

  fix(text: string): string {
    let removed = false;
    const fixed = text.replace(URL, (match) => {
      const url = match.replace(TRAILING, '');
      const tail = match.slice(url.length);
      const replacement = this.resolve(url);
      if (replacement !== url) {
        info(replacement ? `Link fixed: ${url} -> ${replacement}` : `Link removed: ${url}`);
      }
      if (replacement === undefined) removed = true;
      return (replacement ?? '') + tail;
    });
    if (!removed) return fixed;
    // A removed link can leave "()" or a double space behind.
    return fixed
      .replace(/\(\s*\)/g, '')
      .replace(/ {2,}/g, ' ')
      .replace(/ ([.,;:!?])/g, '$1')
      .trim();
  }
}
