import fs from 'fs';
import path from 'path';
import { info, warning } from '../logging/index.js';
import type { BotSettings } from '../settings.js';

// Above this, putting the whole docs in every prompt starts to cost real
// money and time per answer, and models begin to miss the one paragraph that
// matters. That is the point to add retrieval, such as Postgres full text
// search, instead of growing the prompt.
const WARN_TOKENS = 60_000;

type KnowledgeSettings = NonNullable<NonNullable<BotSettings['plugins']['oracle']>['knowledge']>;

export interface Knowledge {
  text: string;
  pages: number;
  // About four characters per token. Only used for the size warning, so a
  // real tokenizer would not be worth the dependency.
  tokens: number;
}

// "using/commands.md" -> "<url>/using/commands/", "index.mdx" -> "<url>/",
// which is how Starlight and most static site generators lay pages out.
function pageUrl(base: string, relative: string): string {
  const route = relative.replace(/\.mdx?$/, '').replace(/(^|\/)index$/, '');
  const root = base.endsWith('/') ? base : `${base}/`;
  return route ? `${root}${route}/` : root;
}

// Front matter is site metadata. Only its title is worth keeping, as the
// page heading; the rest would be noise in the prompt.
function splitFrontMatter(source: string): { title: string | undefined; body: string } {
  const match = source.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { title: undefined, body: source };
  const title = match[1]!
    .match(/^title:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^['"]|['"]$/g, '');
  return { title, body: source.slice(match[0].length) };
}

function listPages(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.mdx?$/.test(file))
    .map((file) => file.split(path.sep).join('/'))
    .sort();
}

// Read once at startup. Changing the docs is a restart, the same as changing
// settings.yaml.
export function loadKnowledge(settings: KnowledgeSettings): Knowledge {
  const pages = listPages(settings.path);
  if (pages.length === 0) {
    throw new Error(`plugins.oracle.knowledge.path ${settings.path} has no .md or .mdx pages`);
  }

  const sections = pages.map((relative) => {
    const source = fs.readFileSync(path.join(settings.path, relative), 'utf8');
    const { title, body } = splitFrontMatter(source);
    // MDX pages import their components at the top; only the text matters.
    const text = relative.endsWith('.mdx') ? body.replace(/^import .*$\n?/gm, '') : body;
    const link = settings.url ? ` (${pageUrl(settings.url, relative)})` : '';
    // "# Page:" so a page start cannot be mistaken for one of the page's own
    // "##" sections.
    return `# Page: ${title ?? relative}${link}\n\n${text.trim()}`;
  });

  const text = sections.join('\n\n');
  const tokens = Math.round(text.length / 4);
  info(`Knowledge: ${pages.length} pages from ${settings.path}, about ${tokens} tokens`);
  if (tokens > WARN_TOKENS) {
    warning(
      `Knowledge is about ${tokens} tokens, more than ${WARN_TOKENS}. Every answer sends all ` +
        'of it, so consider retrieval instead of the whole docs.'
    );
  }

  return { text, pages: pages.length, tokens };
}
