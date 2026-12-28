// Document helpers that work on plain TipTap JSON, so the server and agents can read and edit
// pages without a browser: markdown in and out, stable block ids, and text anchors for ink.
import { nanoid } from 'nanoid';
import { PAPER, type DocNode, type PageLayout } from './types';

/** Block types that get a stable id (attrs.bid) ink can pin to. */
export const BLOCK_TYPES = [
  'paragraph', 'heading', 'codeBlock', 'blockquote', 'bulletList', 'orderedList', 'taskList',
  'listItem', 'taskItem', 'horizontalRule', 'sketch', 'mermaid', 'rawBlock',
];
const BLOCKS = new Set(BLOCK_TYPES);

export const newBid = () => nanoid(8);

export const emptyDoc = (): DocNode => ({ type: 'doc', content: [{ type: 'paragraph', attrs: { bid: newBid() } }] });

/** Gives every block an id and replaces duplicates (splitting a paragraph copies its id). */
export function ensureIds(doc: DocNode): DocNode {
  const seen = new Set<string>();
  const walk = (n: DocNode): DocNode => {
    let out = n;
    if (BLOCKS.has(n.type)) {
      const bid = n.attrs?.bid;
      if (!bid || seen.has(bid)) out = { ...n, attrs: { ...n.attrs, bid: newBid() } };
      seen.add(out.attrs!.bid);
    }
    return out.content ? { ...out, content: out.content.map(walk) } : out;
  };
  return walk(doc);
}

// ---- Reading ---------------------------------------------------------------------------

export function plainText(n: DocNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return (n.content ?? []).map(plainText).join('');
}

const sameMark = (a: { type: string; attrs?: Record<string, any> }, b: typeof a) => a.type === b.type && a.attrs?.href === b.attrs?.href;

/** Text with its marks as markdown. Nesting follows how far each mark runs, so output re-parses the same. */
export function inlineMd(content: DocNode[] = []): string {
  // Ink anchors split text into pieces; join them again so they never change the markdown.
  const runs: DocNode[] = [];
  for (const n of content) {
    const marks = (n.marks ?? []).filter((m) => m.type !== 'inkAnchor');
    const last = runs.at(-1);
    if (n.type === 'text' && last?.type === 'text' && last.marks!.length === marks.length && marks.every((m) => last.marks!.some((x) => sameMark(x, m)))) last.text += n.text ?? '';
    else runs.push({ ...n, marks });
  }
  type M = NonNullable<DocNode['marks']>[number];
  const opener = (m: M) => ({ bold: '**', italic: '*', strike: '~~', link: '[' })[m.type] ?? '';
  const closer = (m: M) => (m.type === 'link' ? `](${m.attrs?.href ?? ''})` : opener(m));
  const has = (n: DocNode | undefined, m: M) => !!n?.marks?.some((x) => sameMark(x, m));
  const reach = (i: number, m: M) => { let k = i; while (has(runs[k], m)) k++; return k; };
  let out = '';
  const open: M[] = [];
  const closeTo = (len: number) => {
    // "**word **" isn't bold in markdown: keep trailing spaces outside.
    while (open.length > len) { const ws = out.match(/ *$/)![0]; out = out.slice(0, out.length - ws.length) + closer(open.pop()!) + ws; }
  };
  runs.forEach((n, i) => {
    const keep = open.findIndex((m) => !has(n, m));
    if (keep !== -1) closeTo(keep);
    if (n.type === 'hardBreak') { out += '  \n'; return; }
    if (n.type !== 'text') return;
    let t = n.text ?? '';
    const fresh = n.marks!.filter((m) => m.type !== 'code' && opener(m) && !open.some((o) => sameMark(o, m))).sort((a, b) => reach(i, b) - reach(i, a));
    if (fresh.length) { const ws = t.match(/^ */)![0]; out += ws; t = t.slice(ws.length); }
    for (const m of fresh) { out += opener(m); open.push(m); }
    out += n.marks!.some((m) => m.type === 'code') ? (t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``) : t;
  });
  closeTo(0);
  return out;
}

export interface Line {
  /** The leaf block this line is. */
  bid?: string;
  /** Every block id that should point at this line (lists and quotes point at their first line). */
  ids: string[];
  md: string;
  node: DocNode;
}

/** The page as markdown lines, one per leaf block, each knowing which block ids it stands for. */
export function docLines(doc: DocNode): Line[] {
  const lines: Line[] = [];
  let pending: string[] = [];
  const emit = (node: DocNode, md: string) => {
    const bid = node.attrs?.bid;
    lines.push({ bid, ids: [...pending, ...(bid ? [bid] : [])], md, node });
    pending = [];
  };
  const walk = (nodes: DocNode[], first: string, rest: string) => {
    nodes.forEach((n, i) => {
      const prefix = i === 0 ? first : rest;
      switch (n.type) {
        case 'paragraph': emit(n, prefix + inlineMd(n.content)); break;
        case 'heading': emit(n, `${prefix}${'#'.repeat(n.attrs?.level ?? 1)} ${inlineMd(n.content)}`); break;
        case 'codeBlock': emit(n, `${prefix}\`\`\`${n.attrs?.language ?? ''}\n${plainText(n)}\n\`\`\``); break;
        case 'horizontalRule': emit(n, `${prefix}---`); break;
        case 'mermaid': emit(n, `${prefix}\`\`\`mermaid\n${n.attrs?.source ?? ''}\n\`\`\``); break;
        case 'sketch': emit(n, `${prefix}${n.attrs?.auto ? '[drawing]' : '[sketch area]'}`); break;
        case 'rawBlock': emit(n, prefix + (n.attrs?.source ?? '')); break;
        case 'blockquote':
          if (n.attrs?.bid) pending.push(n.attrs.bid);
          walk(n.content ?? [], prefix + '> ', rest + '> ');
          break;
        case 'bulletList': case 'orderedList': case 'taskList': {
          if (n.attrs?.bid) pending.push(n.attrs.bid);
          (n.content ?? []).forEach((item, k) => {
            const marker = n.type === 'orderedList' ? `${(n.attrs?.start ?? 1) + k}. ` : n.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : '- ';
            if (item.attrs?.bid) pending.push(item.attrs.bid);
            const lead = k === 0 ? prefix : rest;
            walk(item.content ?? [], lead + marker, rest + ' '.repeat(marker.length));
          });
          break;
        }
        default:
          if (n.content) walk(n.content, prefix, rest);
      }
    });
  };
  walk(doc.content ?? [], '', '');
  return lines;
}

/** The words a text anchor covers. */
export function markedText(doc: DocNode, markId: string): string {
  let out = '';
  const walk = (n: DocNode) => {
    if (n.type === 'text' && n.marks?.some((m) => m.type === 'inkAnchor' && m.attrs?.id === markId)) out += n.text;
    n.content?.forEach(walk);
  };
  walk(doc);
  return out;
}

export function findBlock(doc: DocNode, bid: string): DocNode | undefined {
  if (doc.attrs?.bid === bid) return doc;
  for (const c of doc.content ?? []) {
    const f = findBlock(c, bid);
    if (f) return f;
  }
  return undefined;
}

// ---- Editing -------------------------------------------------------------------------------

/** Index of the top-level block that is or contains `bid`. */
function topIndex(doc: DocNode, bid: string): number {
  return (doc.content ?? []).findIndex((c) => !!findBlock(c, bid));
}

export function insertBlocks(doc: DocNode, blocks: DocNode[], afterBid?: string): DocNode {
  const content = [...(doc.content ?? [])];
  let at = afterBid ? topIndex(doc, afterBid) + 1 : content.length;
  if (afterBid && at === 0) throw new Error(`No block with id ${afterBid}.`);
  // Fill a trailing empty paragraph instead of leaving it above the new text.
  const last = content[content.length - 1];
  if (!afterBid && last?.type === 'paragraph' && !last.content?.length && content.length > 0) {
    content.pop();
    at = content.length;
  }
  content.splice(at, 0, ...blocks);
  return ensureIds({ ...doc, content });
}

function mapBlocks(doc: DocNode, bid: string, fn: (n: DocNode) => DocNode[]): { doc: DocNode; found: boolean } {
  let found = false;
  const walk = (n: DocNode): DocNode => {
    if (!n.content) return n;
    const content: DocNode[] = [];
    for (const c of n.content) {
      if (c.attrs?.bid === bid) { found = true; content.push(...fn(c)); }
      else content.push(walk(c));
    }
    return { ...n, content };
  };
  const out = walk(doc);
  if (!out.content?.length) out.content = [{ type: 'paragraph', attrs: { bid: newBid() } }];
  return { doc: ensureIds(out), found };
}

export function replaceBlock(doc: DocNode, bid: string, blocks: DocNode[]): DocNode {
  const r = mapBlocks(doc, bid, (old) => {
    // A single replacement block keeps the old id, so ink pinned to it stays put.
    if (blocks.length === 1 && blocks[0].type === old.type) return [{ ...blocks[0], attrs: { ...blocks[0].attrs, bid } }];
    if (blocks.length && (old.type === 'listItem' || old.type === 'taskItem')) {
      return [{ ...old, content: blocks.flatMap((b) => (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') ? (b.content?.[0]?.content ?? []) : [b]) }];
    }
    return blocks.length ? [{ ...blocks[0], attrs: { ...blocks[0].attrs, bid } }, ...blocks.slice(1)] : blocks;
  });
  if (!r.found) throw new Error(`No block with id ${bid}.`);
  return r.doc;
}

export function deleteBlock(doc: DocNode, bid: string): DocNode {
  const r = mapBlocks(doc, bid, () => []);
  if (!r.found) throw new Error(`No block with id ${bid}.`);
  return r.doc;
}

export function updateBlockAttrs(doc: DocNode, bid: string, attrs: Record<string, unknown>): DocNode {
  return mapBlocks(doc, bid, (n) => [{ ...n, attrs: { ...n.attrs, ...attrs } }]).doc;
}

/** Text of a paragraph or heading with one character per position, so offsets line up with nodes. */
export const flatText = (n: DocNode) => (n.content ?? []).map((c) => (c.type === 'text' ? c.text ?? '' : '\u0000')).join('');

/** Adds a mark over characters [start, end) of a paragraph or heading. */
export function markRange(n: DocNode, start: number, end: number, mark: NonNullable<DocNode['marks']>[number]): DocNode {
  const content: DocNode[] = [];
  let offset = 0;
  for (const c of n.content ?? []) {
    const len = c.type === 'text' ? (c.text ?? '').length : 1;
    const a = offset, b = offset + len;
    offset = b;
    if (c.type !== 'text' || b <= start || a >= end) { content.push(c); continue; }
    const t = c.text ?? '';
    const s0 = Math.max(start - a, 0), e0 = Math.min(end - a, len);
    if (s0 > 0) content.push({ ...c, text: t.slice(0, s0) });
    content.push({ ...c, text: t.slice(s0, e0), marks: [...(c.marks ?? []), mark] });
    if (e0 < len) content.push({ ...c, text: t.slice(e0) });
  }
  return { ...n, content };
}

/**
 * Pins a text anchor (an inkAnchor mark) on the first place `quote` appears.
 * Returns the id of the block it landed in, or null if the text isn't on the page.
 */
export function markQuote(doc: DocNode, quote: string, markId: string, tone = 'agent'): { doc: DocNode; bid: string } | null {
  let hit: string | null = null;
  const q = quote.trim();
  if (!q) return null;
  const walk = (n: DocNode): DocNode => {
    if (hit) return n;
    if ((n.type === 'paragraph' || n.type === 'heading') && n.content) {
      const text = flatText(n);
      let start = text.indexOf(q);
      if (start === -1) start = text.toLowerCase().indexOf(q.toLowerCase());
      if (start === -1) return n;
      hit = n.attrs?.bid ?? null;
      return markRange(n, start, start + q.length, { type: 'inkAnchor', attrs: { id: markId, tone } });
    }
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  const out = walk(doc);
  return hit ? { doc: out, bid: hit } : null;
}
// ---- Layout estimate -----------------------------------------------------------------------

export const TITLE_HEIGHT = 96;

/** Rough block positions for when no browser has laid the page out yet. */
export function estimateLayout(doc: DocNode): PageLayout {
  let y = PAPER.top + TITLE_HEIGHT;
  const blocks: PageLayout['blocks'] = [];
  for (const line of docLines(doc)) {
    const n = line.node;
    const text = plainText(n);
    const wrap = (charW: number, lh: number) => Math.max(1, Math.ceil((text.length * charW) / (PAPER.column - 40))) * lh;
    const h =
      n.type === 'heading' ? ([0, 46, 38, 32][n.attrs?.level ?? 1] ?? 28) + 12
      : n.type === 'codeBlock' ? text.split('\n').length * 21 + 32
      : n.type === 'sketch' ? (n.attrs?.height ?? 320) + (n.attrs?.auto ? 0 : 16)
      : n.type === 'mermaid' ? 340
      : n.type === 'rawBlock' ? String(n.attrs?.source ?? '').split('\n').length * 30 + 12
      : n.type === 'horizontalRule' ? 26
      : wrap(8.4, 27) + 6;
    for (const id of line.ids) blocks.push({ id, top: y, height: h });
    y += h;
  }
  return { width: PAPER.width, blocks };
}
