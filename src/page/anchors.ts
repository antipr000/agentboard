// Pinning ink to text. Every mark on a page is stored relative to the block (or the words) it
// belongs to, so when text above it grows or shrinks, the ink moves with its paragraph.
import type { Editor } from '@tiptap/core';
import { nanoid } from 'nanoid';
import { boxOf, elBounds, pinPoint, toMap, translated, type Box, type ElMap, type Pt } from '../../shared/geometry';
import type { Anchor, El, PageLayout } from '../../shared/types';
import { PAPER } from '../../shared/types';

/** group: a list or quote around other blocks. blank: an empty line. */
export interface BlockBox { id: string; top: number; bottom: number; depth: number; kind: 'text' | 'blank' | 'sketch' | 'group' }
export interface Measured {
  blocks: Map<string, BlockBox>;
  list: BlockBox[];
  marks: Map<string, { x: number; y: number; box: Box }>;
}

/** Where every block and text anchor sits, relative to the top-left of the paper. */
export function measure(paper: HTMLElement): Measured {
  const origin = paper.getBoundingClientRect();
  const blocks = new Map<string, BlockBox>();
  const list: BlockBox[] = [];
  paper.querySelectorAll<HTMLElement>('.ProseMirror [data-bid]').forEach((el) => {
    const id = el.dataset.bid!;
    if (blocks.has(id)) return;
    const r = el.getBoundingClientRect();
    let depth = 0;
    for (let p = el.parentElement; p && !p.classList.contains('ProseMirror'); p = p.parentElement) if (p.dataset.bid) depth++;
    const kind = el.classList.contains('sketch-block') ? 'sketch' : el.querySelector('[data-bid]') ? 'group' : el.tagName === 'P' && !el.textContent ? 'blank' : 'text';
    const b: BlockBox = { id, top: r.top - origin.top, bottom: r.bottom - origin.top, depth, kind };
    blocks.set(id, b);
    list.push(b);
  });
  const marks = new Map<string, { x: number; y: number; box: Box }>();
  paper.querySelectorAll<HTMLElement>('.ProseMirror [data-ink]').forEach((el) => {
    const id = el.dataset.ink!;
    const rects = [...el.getClientRects()];
    if (!rects.length) return;
    const first = rects[0];
    const x1 = Math.min(...rects.map((r) => r.left)) - origin.left, y1 = Math.min(...rects.map((r) => r.top)) - origin.top;
    const x2 = Math.max(...rects.map((r) => r.right)) - origin.left, y2 = Math.max(...rects.map((r) => r.bottom)) - origin.top;
    const prev = marks.get(id);
    if (prev) {
      const b = prev.box;
      const nx = Math.min(b.x, x1), ny = Math.min(b.y, y1);
      prev.box = { x: nx, y: ny, w: Math.max(b.x + b.w, x2) - nx, h: Math.max(b.y + b.h, y2) - ny };
    } else {
      marks.set(id, { x: first.left - origin.left, y: first.top - origin.top, box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } });
    }
  });
  return { blocks, list, marks };
}

export function toLayout(m: Measured): PageLayout {
  return { width: PAPER.width, blocks: m.list.map((b) => ({ id: b.id, top: Math.round(b.top), height: Math.round(b.bottom - b.top) })) };
}

export type Zone = { in: 'text' | 'blank' | 'margin' } | { in: 'sketch'; id: string };

/**
 * What a mark was drawn on, going by where most of its ink is: words (an annotation), a margin,
 * a drawing, or empty space.
 */
export function zoneOf(el: El, m: Measured, map: ElMap): Zone {
  // An arrow between two shapes belongs to them, wherever it runs.
  if (el.type === 'connector' && el.start.elementId && el.end.elementId) return { in: 'text' };
  const b = elBounds(el, map);
  const cx = b.x + b.w / 2;
  if (cx < PAPER.margin - 14 || cx > PAPER.margin + PAPER.column + 14) return { in: 'margin' };
  const ys = el.type === 'path' ? el.points.map((p) => el.y + p[1]) : Array.from({ length: 11 }, (_, i) => b.y + (b.h * i) / 10);
  // Underlines sit just below the words they mark, so text reaches a little past its last line.
  const under = el.type === 'path' && b.h < 16 && b.w > 24 ? 14 : 8;
  const firstTop = Math.min(...m.list.map((x) => x.top));
  const votes = new Map<string, number>();
  for (const y of ys) {
    const sketch = m.list.find((x) => x.kind === 'sketch' && y >= x.top && y <= x.bottom);
    const text = y < firstTop || m.list.some((x) => x.kind === 'text' && y >= x.top - 3 && y <= x.bottom + under);
    const k = sketch ? `#${sketch.id}` : text ? 'text' : 'blank';
    votes.set(k, (votes.get(k) ?? 0) + 1);
  }
  const [top] = [...votes].sort((p, q) => q[1] - p[1])[0];
  return top[0] === '#' ? { in: 'sketch', id: top.slice(1) } : { in: top as 'text' | 'blank' };
}

/** Block under a vertical position: the innermost one containing it, else the nearest. */
function blockAt(m: Measured, y: number): BlockBox | undefined {
  let best: BlockBox | undefined;
  for (const b of m.list) if (y >= b.top && y <= b.bottom && (!best || b.depth > best.depth)) best = b;
  if (best) return best;
  let bestD = Infinity;
  for (const b of m.list) {
    const d = y < b.top ? b.top - y : y - b.bottom;
    // Prefer the block above, so notes under the last paragraph stay with it.
    const w = y > b.bottom ? d : d * 1.5;
    if (w < bestD) { bestD = w; best = b; }
  }
  return best;
}

/** Works out the anchor for an element from where it is now. */
export function anchorFor(el: El, m: Measured, all: El[]): Anchor | undefined {
  // Arrows between two shapes follow the shapes; nothing to pin.
  if (el.type === 'connector' && el.start.elementId && el.end.elementId) return undefined;
  const p = pinPoint(el, toMap(all));
  const block = blockAt(m, p.y);
  const anchor: Anchor = { blockId: block?.id, dy: block ? p.y - block.top : p.y };
  const markId = el.anchor?.markId;
  const mark = markId ? m.marks.get(markId) : undefined;
  // Just attached to words that haven't been measured yet: keep the attachment as made.
  if (markId && !mark && el.anchor?.mdx !== undefined) return { ...anchor, markId, mdx: el.anchor.mdx, mdy: el.anchor.mdy };
  if (mark && markId) {
    // Stay attached to the words while the mark still sits on or near them.
    const b = el.type === 'connector' ? { x: p.x, y: p.y, w: 0, h: 0 } : boxOf(el);
    const pad = 36;
    const near = b.x < mark.box.x + mark.box.w + pad && b.x + b.w > mark.box.x - pad && b.y < mark.box.y + mark.box.h + pad && b.y + b.h > mark.box.y - pad;
    if (near) return { ...anchor, markId, mdx: p.x - mark.x, mdy: p.y - mark.y };
  }
  return anchor;
}

/** Moves an element to where its anchor says it should be. Returns the same object if it's already there. */
export function resolve(el: El, m: Measured, map: ElMap): El {
  const a = el.anchor;
  if (!a || el.detached) return el;
  let target: Pt | undefined;
  const p = pinPoint(el, map);
  const mark = a.markId ? m.marks.get(a.markId) : undefined;
  if (mark && a.mdx !== undefined && a.mdy !== undefined) target = { x: mark.x + a.mdx, y: mark.y + a.mdy };
  else if (a.blockId && m.blocks.has(a.blockId)) target = { x: p.x, y: m.blocks.get(a.blockId)!.top + a.dy };
  if (!target) return el;
  const dx = target.x - p.x, dy = target.y - p.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return el;
  return translated(el, dx, dy);
}

/** Snaps a rough selection to words: a word counts if at least half of it was covered. */
function wholeWords(doc: Editor['state']['doc'], from: number, to: number): [number, number] {
  const a = doc.resolve(from);
  if (!a.sameParent(doc.resolve(to))) return [from, to];
  const base = a.start();
  const text = a.parent.textBetween(0, a.parent.content.size, undefined, ' ');
  let s = from - base, e = to - base;
  const word = (i: number): [number, number] => {
    let x = i, y = i;
    while (x > 0 && /\S/.test(text[x - 1])) x--;
    while (y < text.length && /\S/.test(text[y])) y++;
    return [x, y];
  };
  if (/\S/.test(text[s] ?? ' ')) { const [x, y] = word(s); s = y < e && y - s < (y - x) / 2 ? y : x; }
  if (/\S/.test(text[e - 1] ?? ' ')) { const [x, y] = word(e - 1); e = x > s && e - x < (y - x) / 2 ? x : y; }
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return s < e ? [base + s, base + e] : [from, to];
}

/**
 * When a stroke or shape is drawn over words (circling, underlining, highlighting), pin it to
 * exactly those words with an invisible text anchor, so it follows them as the text changes.
 */
export function attachToText(el: El, editor: Editor, paper: HTMLElement): El {
  if (!['path', 'ellipse', 'rect'].includes(el.type)) return el;
  const origin = paper.getBoundingClientRect();
  let { x, y, w, h } = boxOf(el);
  // An underline sits below the words it marks.
  if (el.type === 'path' && h < 16 && w > 12) { y -= 22; h += 24; }
  const box = { left: origin.left + x - 3, right: origin.left + x + w + 3, top: origin.top + y - 3, bottom: origin.top + y + h + 3 };
  const view = editor.view;
  let from = Infinity, to = -Infinity, count = 0;
  view.state.doc.descendants((node, pos) => {
    if (count > 600) return false;
    if (!node.isTextblock) return true;
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (!dom?.getBoundingClientRect) return false;
    const r = dom.getBoundingClientRect();
    if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) return false;
    node.forEach((child, offset) => {
      if (!child.isText) return;
      for (let i = 0; i < child.text!.length; i++) {
        const p = pos + 1 + offset + i;
        const a = view.coordsAtPos(p, 1);
        const cx = a.left + 3, cy = (a.top + a.bottom) / 2;
        if (cx >= box.left && cx <= box.right && cy >= box.top && cy <= box.bottom) {
          from = Math.min(from, p);
          to = Math.max(to, p + 1);
          count++;
        }
      }
    });
    return false;
  });
  if (!count || count > 500) return el;
  [from, to] = wholeWords(view.state.doc, from, to);
  const markId = nanoid(8);
  const mark = view.state.schema.marks.inkAnchor.create({ id: markId });
  view.dispatch(view.state.tr.addMark(from, to, mark).setMeta('addToHistory', false));
  // The view re-renders synchronously, so measure the new span exactly as resolve() will.
  const span = paper.querySelector<HTMLElement>(`[data-ink="${markId}"]`)?.getClientRects()[0];
  const c = span ?? view.coordsAtPos(from, 1);
  const mx = c.left - origin.left, my = c.top - origin.top;
  const pin = pinPoint(el, new Map());
  // A box or circle around words shouldn't cover them up.
  const style = el.type === 'path' ? el.style : { ...el.style, fill: 'none' };
  return { ...el, style, anchor: { ...(el.anchor ?? { dy: 0 }), markId, mdx: pin.x - mx, mdy: pin.y - my } };
}
