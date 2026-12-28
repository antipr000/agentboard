// Combining two versions of a page's text, block by block, and carrying ink over to rewritten text.
import { ensureIds, findBlock, flatText, markQuote, markRange, markedText, newBid, plainText } from './doc';
import { blockMd, type Segment } from './md';
import type { DocNode, El, SourceBlock } from './types';

const LIST = /List$/;
const textOf = (n: DocNode) => (/Item$/.test(n.type) ? (n.content ?? []).map((c) => blockMd(c)).join(' ') : blockMd(n));
const TEXTBLOCK = new Set(['paragraph', 'heading']);

// ---- Similarity -----------------------------------------------------------------------------

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** 0..1: how much of their wording two texts share. */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return 0;
  const count = new Map<string, number>();
  for (const w of wa) count.set(w, (count.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) { const c = count.get(w) ?? 0; if (c) { shared++; count.set(w, c - 1); } }
  return (2 * shared) / (wa.length + wb.length);
}

/** Best in-order pairing of two lists: maximizes total score, ignoring pairs below `min`. */
function pairUp<A, B>(as: A[], bs: B[], score: (a: A, b: B) => number, min: number): [number, number][] {
  const n = as.length, m = bs.length;
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const s = as.map((a) => bs.map((b) => { const v = score(a, b); return v >= min ? v : -1; }));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s[i][j] > 0 ? s[i][j] + best[i + 1][j + 1] : 0);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (s[i][j] > 0 && best[i][j] === s[i][j] + best[i + 1][j + 1]) out.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return out;
}

// ---- Carrying ids and ink from an old block to its rewritten version -------------------------

type InkMark = NonNullable<DocNode['marks']>[number];
interface InkRange { start: number; end: number; mark: InkMark }

function inkRanges(n: DocNode): InkRange[] {
  const out = new Map<string, InkRange>();
  let offset = 0;
  for (const c of n.content ?? []) {
    const len = c.type === 'text' ? (c.text ?? '').length : 1;
    for (const mark of c.marks ?? []) {
      if (mark.type !== 'inkAnchor') continue;
      const r = out.get(mark.attrs!.id);
      if (r) r.end = offset + len; else out.set(mark.attrs!.id, { start: offset, end: offset + len, mark });
    }
    offset += len;
  }
  return [...out.values()];
}

/** Where the words at [s, e) of the old text are in the new text, or null if they're gone. */
export function mapRange(old: string, now: string, s: number, e: number): [number, number] | null {
  const quote = old.slice(s, e);
  if (!quote.trim()) return null;
  // Still there word for word: take the occurrence with the most matching text around it.
  let best: [number, number] | null = null, bestScore = -1;
  for (let i = now.indexOf(quote); i !== -1; i = now.indexOf(quote, i + 1)) {
    let k = 0;
    while (k < 40 && s - k > 0 && i - k > 0 && old[s - k - 1] === now[i - k - 1]) k++;
    let j = 0;
    while (j < 40 && e + j < old.length && i + quote.length + j < now.length && old[e + j] === now[i + quote.length + j]) j++;
    if (k + j > bestScore) { bestScore = k + j; best = [i, i + quote.length]; }
  }
  if (best) return best;
  // Reworded ("3 times" became "5 times"): use what now sits between the words that surrounded it.
  const tok = (t: string) => [...t.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0].toLowerCase(), a: m.index, b: m.index + m[0].length }));
  const ot = tok(old), nt = tok(now);
  const pairs = pairUp(ot, nt, (a, b) => (a.w === b.w ? 1 : 0), 1);
  if (pairs.length < Math.max(ot.length, nt.length) * 0.4) return null;
  const before = pairs.filter(([i]) => ot[i].b <= s).at(-1), after = pairs.find(([i]) => ot[i].a >= e);
  const atStart = !ot.some((t) => t.b <= s), atEnd = !ot.some((t) => t.a >= e);
  if ((!before && !atStart) || (!after && !atEnd)) return null;
  const inside = nt.filter((_, i) => (!before || i > before[1]) && (!after || i < after[1]));
  if (!inside.length) return null;
  const range: [number, number] = [inside[0].a, inside.at(-1)!.b];
  return range[1] - range[0] <= Math.max(3 * (e - s), 40) ? range : null;
}

/** Gives a rewritten block the old block's ids, and re-marks the words its ink was attached to. */
function transfer(old: DocNode, now: DocNode): DocNode {
  let out: DocNode = { ...now, attrs: { ...now.attrs, bid: old.attrs?.bid } };
  if (TEXTBLOCK.has(old.type) && TEXTBLOCK.has(now.type)) {
    const a = flatText(old), b = flatText(now);
    for (const r of inkRanges(old)) {
      const to = mapRange(a, b, r.start, r.end);
      if (to) out = markRange(out, to[0], to[1], r.mark);
    }
    return out;
  }
  if (old.content && now.content && !now.content.some((c) => c.type === 'text') && !old.content.some((c) => c.type === 'text')) {
    const pairs = pairUp(old.content, now.content, (x, y) => (x.type === y.type || (/Item$/.test(x.type) && /Item$/.test(y.type)) ? Math.max(similarity(textOf(x), textOf(y)), LIST.test(x.type) ? 0.35 : 0) : 0), 0.3);
    const to = new Map(pairs.map(([i, j]) => [j, i]));
    out = { ...out, content: now.content.map((c, j) => (to.has(j) ? transfer(old.content![to.get(j)!], c) : c)) };
  }
  return out;
}

const stripIds = (n: DocNode): DocNode => ({
  ...n,
  ...(n.attrs ? { attrs: { ...n.attrs, bid: undefined } } : {}),
  ...(n.marks ? { marks: n.marks.filter((m) => m.type !== 'inkAnchor') } : {}),
  ...(n.content ? { content: n.content.map(stripIds) } : {}),
});

// ---- Three-way merge --------------------------------------------------------------------------

/** What counts as a change to a block. With `ink`, attaching a mark to its words counts too. */
const blockKey = (n: DocNode, ink: boolean): string => {
  if (n.type === 'sketch') return `sketch ${n.attrs?.height} ${!!n.attrs?.auto}`;
  const ids: string[] = [];
  const walk = (x: DocNode) => { x.marks?.forEach((m) => m.type === 'inkAnchor' && !ids.includes(m.attrs!.id) && ids.push(m.attrs!.id)); x.content?.forEach(walk); };
  if (ink) walk(n);
  return `${n.type} ${blockMd(n)}\u0001${ids.join()}`;
};

/**
 * Merges two edits of the same starting text. Blocks changed on one side take that side; blocks
 * changed on both keep both versions, one after the other, so nobody's words are lost.
 */
function threeWay(base: Map<string, string>, local: DocNode[], current: DocNode[], key: (n: DocNode) => string, carry: boolean): { content: DocNode[]; conflicts: number } {
  const id = (n: DocNode) => n.attrs?.bid as string;
  const mine = new Map(local.map((n) => [id(n), n]));
  const theirs = new Set(current.map(id));
  const out: DocNode[] = [];
  let conflicts = 0;
  for (const cur of current) {
    const b = base.get(id(cur)), l = mine.get(id(cur));
    if (b === undefined) { out.push(cur); continue; }
    const curChanged = key(cur) !== b;
    if (!l) { if (curChanged) out.push(cur); continue; }
    if (!curChanged || key(l) === key(cur)) { out.push(l); continue; }
    out.push(carry ? transfer(l, cur) : cur);
    if (key(l) !== b) { out.push({ ...stripIds(l), attrs: { ...l.attrs, bid: newBid() } }); conflicts++; }
  }
  // Blocks only this side has: new ones, drawings, and edited ones the other side deleted.
  local.forEach((l, i) => {
    if (theirs.has(id(l)) || (base.has(id(l)) && key(l) === base.get(id(l)))) return;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) { const j = out.findIndex((n) => id(n) === id(local[k])); if (j !== -1) { at = j + 1; break; } }
    out.splice(at, 0, l);
  });
  return { content: out, conflicts };
}

/** Someone edited an older copy of the page: apply their changes on top of the current one. */
export function mergeDocs(base: DocNode, local: DocNode, current: DocNode): DocNode {
  const key = (n: DocNode) => blockKey(n, true);
  const m = threeWay(new Map((base.content ?? []).map((n) => [n.attrs?.bid, key(n)])), local.content ?? [], current.content ?? [], key, false);
  return ensureIds({ type: 'doc', content: m.content.length ? m.content : [{ type: 'paragraph' }] });
}

// ---- Files ------------------------------------------------------------------------------------

/** Which old block each new segment came from: unchanged first, then reworded, then moved. */
function align(blocks: SourceBlock[], segs: Segment[]): Map<number, number> {
  const to = new Map<number, number>();
  const used = new Set<number>();
  const link = (i: number, j: number) => { to.set(j, i); used.add(i); };
  const same = pairUp(blocks, segs, (a, b) => (a.src === b.src ? 1 : 0), 1);
  same.forEach(([i, j]) => link(i, j));
  let pi = 0, pj = 0;
  for (const [i, j] of [...same, [blocks.length, segs.length] as [number, number]]) {
    const as = blocks.slice(pi, i), bs = segs.slice(pj, j);
    const min = as.length === 1 && bs.length === 1 ? 0.2 : 0.4;
    for (const [x, y] of pairUp(as, bs, (a, b) => (a.type === b.node.type ? 1 : 0.6) * similarity(a.sig, blockMd(b.node)), min)) link(pi + x, pj + y);
    pi = i + 1; pj = j + 1;
  }
  segs.forEach((s, j) => {
    if (to.has(j)) return;
    let best = -1, bestS = 0.6;
    blocks.forEach((b, i) => { if (!used.has(i)) { const v = b.src === s.src ? 2 : similarity(b.sig, blockMd(s.node)); if (v > bestS) { best = i; bestS = v; } } });
    if (best !== -1) link(best, j);
  });
  return to;
}

export interface FileMerge { doc: DocNode; blocks: SourceBlock[]; conflicts: number }

/** The file changed on disk: bring the page up to date, keeping ids, ink, drawings and unsaved edits. */
export function mergeFile(blocks: SourceBlock[], doc: DocNode, segs: Segment[]): FileMerge {
  const from = align(blocks, segs);
  const current = segs.map((s, j) => {
    const old = from.has(j) ? blocks[from.get(j)!].bid : newBid();
    return { ...s.node, attrs: { ...s.node.attrs, bid: old } } as DocNode;
  });
  const base = new Map(blocks.map((b) => [b.bid, `${b.type} ${b.sig}\u0001`]));
  const m = threeWay(base, doc.content ?? [], current, (n) => blockKey(n, false), true);
  const next = segs.map((s, j): SourceBlock => ({ bid: current[j].attrs!.bid, type: s.node.type, sig: blockMd(s.node), src: s.src, gap: s.gap }));
  return { doc: ensureIds({ type: 'doc', content: m.content.length ? m.content : [{ type: 'paragraph' }] }), blocks: next, conflicts: m.conflicts };
}

/**
 * After the text changed, checks every mark still has the words or block it was on. Marks that
 * lost theirs are set aside (detached) with the old text; if that text comes back, so do they.
 */
export function reattach(before: DocNode, after: DocNode, elements: El[]): { doc: DocNode; changed: El[]; lost: number; found: number } {
  let doc = after;
  let lost = 0, found = 0;
  const changed: El[] = [];
  const present = (id: string) => { let hit = false; const w = (n: DocNode) => { if (n.marks?.some((m) => m.type === 'inkAnchor' && m.attrs?.id === id)) hit = true; else n.content?.forEach(w); }; w(doc); return hit; };
  const wordy = (t: string) => t.trim().length >= 6;
  const blockWith = (text: string): string | undefined => {
    let hit: string | undefined;
    const w = (n: DocNode) => { if (!hit && n.attrs?.bid && !n.content?.some((c) => c.attrs?.bid) && plainText(n).trim() === text) hit = n.attrs.bid; n.content?.forEach(w); };
    if (wordy(text)) w(doc);
    return hit;
  };
  for (const el of elements) {
    const a = el.anchor;
    if (!a) continue;
    const { detached, ...rest } = el;
    if (a.markId) {
      const quote = detached?.text ?? markedText(before, a.markId);
      if (!present(a.markId)) {
        const tone = JSON.stringify(before).includes(`"id":"${a.markId}","tone":"agent"`) ? 'agent' : undefined;
        const r = quote && wordy(quote) ? markQuote(doc, quote, a.markId, tone as string) : null;
        if (r) doc = r.doc;
        else if (quote || !a.blockId || !findBlock(doc, a.blockId)) {
          if (!detached) { changed.push({ ...el, detached: { text: quote || 'text that was removed' } }); lost++; }
          continue;
        }
      }
      let bid = a.blockId;
      const w = (n: DocNode, b?: string) => { const here = n.attrs?.bid ?? b; if (n.marks?.some((m) => m.type === 'inkAnchor' && m.attrs?.id === a.markId)) bid ??= here; else n.content?.forEach((c) => w(c, here)); };
      if (!bid || !findBlock(doc, bid)) { bid = undefined; w(doc); }
      if (detached || bid !== a.blockId) { changed.push({ ...rest, anchor: { ...a, blockId: bid } } as El); if (detached) found++; }
      continue;
    }
    if (!a.blockId) continue;
    if (findBlock(doc, a.blockId)) { if (detached) { changed.push(rest as El); found++; } continue; }
    const old = findBlock(before, a.blockId);
    const text = detached?.text ?? (old ? plainText(old).trim() || String(old.attrs?.source ?? '') : '');
    const bid = blockWith(text);
    if (bid) { changed.push({ ...rest, anchor: { ...a, blockId: bid } } as El); if (detached) found++; }
    else if (!detached) { changed.push({ ...el, detached: { text: text.slice(0, 200) || 'text that was removed' } }); lost++; }
  }
  return { doc, changed, lost, found };
}
