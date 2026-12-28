// Markdown files on disk, and the ink saved beside them in .agentboard/<name>.ink.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '../shared/types';

export const MARKDOWN = /\.(md|markdown|mdx)$/i;
const MAX_BYTES = 2_000_000;
const SKIP = new Set(['node_modules', 'dist', 'build', 'vendor', '__pycache__']);

export interface DiskText { text: string; eol: string; bom: boolean }

/** The file's text with plain newlines, or null if it isn't there. */
export function readText(file: string): DiskText | null {
  let s: string;
  try { s = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const bom = s.startsWith('\ufeff');
  if (bom) s = s.slice(1);
  const crlf = s.includes('\r\n');
  return { text: crlf ? s.replace(/\r\n/g, '\n') : s, eol: crlf ? '\r\n' : '\n', bom };
}

export function writeText(file: string, d: DiskText) {
  fs.writeFileSync(file, (d.bom ? '\ufeff' : '') + (d.eol === '\n' ? d.text : d.text.replace(/\n/g, d.eol)));
}

/** Checks a path the user or agent gave and returns the real file. */
export function resolveMarkdown(input: string): string {
  const p = path.resolve(input.trim().replace(/^~(?=\/|$)/, os.homedir()));
  if (!MARKDOWN.test(p)) throw new Error('Only markdown files (.md, .markdown, .mdx) can be opened.');
  if (!fs.existsSync(p)) throw new Error(`There is no file at ${p}.`);
  const real = fs.realpathSync(p);
  const st = fs.statSync(real);
  if (!MARKDOWN.test(real) || !st.isFile()) throw new Error(`${p} is not a markdown file.`);
  if (st.size > MAX_BYTES) throw new Error(`${p} is too large to open (over 2 MB).`);
  return real;
}

const sidecar = (file: string) => path.join(path.dirname(file), '.agentboard', `${path.basename(file)}.ink.json`);

type Ink = Pick<Page, 'doc' | 'elements' | 'layout' | 'file'>;

export function readInk(file: string): Ink | null {
  try {
    const d = JSON.parse(fs.readFileSync(sidecar(file), 'utf8'));
    return d.agentboard === 1 && Array.isArray(d.elements) && d.doc?.type === 'doc' && Array.isArray(d.blocks) ? { ...d, file: { path: file, lead: d.lead ?? '', blocks: d.blocks, eol: '\n', bom: false } } : null;
  } catch { return null; }
}

/** Saves the ink, or removes the ink file when the page no longer has any. */
export function writeInk(page: Page) {
  const f = page.file!;
  const file = sidecar(f.path);
  const has = page.elements.length > 0 || !!page.doc?.content?.some((n) => n.type === 'sketch');
  if (!has) {
    if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      try { fs.rmdirSync(path.dirname(file)); } catch { /* other ink files are in there */ }
    }
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data = JSON.stringify({ agentboard: 1, file: path.basename(f.path), lead: f.lead, blocks: f.blocks, doc: page.doc, elements: page.elements, layout: page.layout });
  fs.writeFileSync(`${file}.tmp`, data);
  fs.renameSync(`${file}.tmp`, file);
}

/** Folders and markdown files in a folder, for the "open file" dialog. */
export function listFolder(dir?: string) {
  const at = path.resolve((dir || os.homedir()).replace(/^~(?=\/|$)/, os.homedir()));
  const entries = fs.readdirSync(at, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !SKIP.has(e.name));
  const sort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return {
    dir: at,
    parent: path.dirname(at) === at ? null : path.dirname(at),
    folders: entries.filter((e) => e.isDirectory()).map((e) => e.name).sort(sort),
    files: entries.filter((e) => e.isFile() && MARKDOWN.test(e.name)).map((e) => e.name).sort(sort),
  };
}
