// Making room for drawings. A drawing owns the lines it is drawn on, as on paper: text that was there
// moves below it, nothing can be written on it, and typing carries on underneath. Annotations are on
// a layer above and never move anything.
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { elBounds, toMap, type Box, type ElMap } from '../../shared/geometry';
import { PAPER, type El } from '../../shared/types';
import { newBid } from '../../shared/doc';

/** Space kept under a drawing, and the height of one empty line. */
export const PAD = 16;
const MIN_ROW = 40, LINE = 35;
/** Extra room under the drawing being worked on, so the next stroke doesn't land on text. */
export const SPARE = 72;
/** How far from the drawing being worked on a stroke can start and still be part of it. */
const NEAR = 40;
/** Overlap too small to see. */
const SLACK = 6;

export interface TopBlock { bid: string; pos: number; size: number; type: string; auto: boolean; blank: boolean; top: number; bottom: number }

/** The page's top-level blocks and where they sit on the paper. */
export function topBlocks(editor: Editor, paper: HTMLElement): TopBlock[] {
  const origin = paper.getBoundingClientRect().top;
  const out: TopBlock[] = [];
  editor.state.doc.forEach((node, pos) => {
    const r = (editor.view.nodeDOM(pos) as HTMLElement | null)?.getBoundingClientRect?.();
    if (!r) return;
    out.push({
      bid: node.attrs.bid, pos, size: node.nodeSize, type: node.type.name, auto: node.type.name === 'sketch' && !!node.attrs.auto,
      blank: node.type.name === 'paragraph' && node.content.size === 0, top: r.top - origin, bottom: r.bottom - origin,
    });
  });
  return out;
}

export const union = (bs: Box[]): Box => {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};

/** Ids of the blocks that hold drawings. */
export function sketchIds(editor: Editor): Set<string> {
  const ids = new Set<string>();
  editor.state.doc.forEach((n) => { if (n.type.name === 'sketch') ids.add(n.attrs.bid); });
  return ids;
}

/** Whether a mark is part of a drawing. Marks from before there were layers are if they're in one. */
export function isDrawing(el: El, rows: Set<string>, map?: ElMap): boolean {
  if (el.layer) return el.layer === 'draw';
  const r = map ? rowOf(el, map) : el.anchor?.blockId;
  return !!r && rows.has(r);
}

/** The block a mark belongs to. An arrow attached to a shape belongs with that shape. */
export function rowOf(el: El, map: ElMap): string | undefined {
  if (el.type === 'connector') {
    const ends = [el.start, el.end].map((e) => map.get(e.elementId ?? '')).filter((e) => !!e && e.type !== 'connector').map((e) => e!.anchor?.blockId);
    // One that joins two drawings belongs to neither.
    if (ends.length) return ends.every((b) => b === ends[0]) ? ends[0] : undefined;
  }
  return el.anchor?.blockId;
}

/** Ink entirely in a margin has no lines to claim. */
export const inMargin = (b: Box) => b.x + b.w < PAPER.margin - 8 || b.x > PAPER.margin + PAPER.column + 8;

/** The drawing a new mark is part of: one it's mostly on, or the one being worked on if it's close. */
export function rowFor(b: Box, rows: TopBlock[], active: string | null): TopBlock | undefined {
  let best: TopBlock | undefined, most = -Infinity;
  for (const r of rows) {
    const over = Math.min(b.y + b.h, r.bottom) - Math.max(b.y, r.top);
    const on = over >= Math.min(Math.max(b.h, 1), r.bottom - r.top) * 0.4 || (r.bid === active && over > -NEAR);
    if (on && over > most) { most = over; best = r; }
  }
  return best;
}

/** Splits newly drawn ink into drawings: marks that touch or nearly touch vertically go together. */
export function clusters(els: El[], map: ElMap): El[][] {
  const out: { els: El[]; bottom: number }[] = [];
  for (const e of [...els].sort((a, b) => elBounds(a, map).y - elBounds(b, map).y)) {
    const b = elBounds(e, map), last = out.at(-1);
    if (last && b.y <= last.bottom + NEAR) { last.els.push(e); last.bottom = Math.max(last.bottom, b.y + b.h); }
    else out.push({ els: [e], bottom: b.y + b.h });
  }
  return out.map((c) => c.els);
}

/**
 * Where a new drawing goes among the text: after the last block whose middle is above it. Anything
 * further down that it covers moves below it. `shift` is how far the drawing itself has to move to
 * clear the block above.
 */
export function spotFor(blocks: TopBlock[], box: Box): { prev: number; shift: number } {
  let prev = -1;
  blocks.forEach((b, i) => { if (!b.blank && (b.top + b.bottom) / 2 <= box.y) prev = i; });
  const top = blocks[prev]?.bottom ?? blocks[0]?.top ?? 0;
  return { prev, shift: top - box.y > SLACK ? top + 4 - box.y : 0 };
}

/** Adds a drawing row where a drawing was made, and returns its block id. */
export function addRow(editor: Editor, paper: HTMLElement, box: Box): string {
  const blocks = topBlocks(editor, paper);
  const { prev, shift } = spotFor(blocks, box);
  const top = box.y + shift, need = top + box.h + PAD;
  const { paragraph, sketch } = editor.schema.nodes;
  let tr = editor.state.tr;

  // Empty lines above the drawing stay, to be written on. The ones it covers are used up by it.
  let last = prev;
  while (blocks[last + 1]?.blank && blocks[last + 1].bottom <= top + SLACK) last++;
  const covered: TopBlock[] = [];
  for (let i = last + 1; i < blocks.length && blocks[i].blank && blocks[i].top < need; i++) covered.push(blocks[i]);
  for (const b of covered.reverse()) tr = tr.delete(b.pos, b.pos + b.size);

  // Drawn below the end of the text: fill the gap with lines, so you can still write above it.
  const from = blocks[last]?.bottom ?? blocks[0]?.top ?? 0;
  const textBelow = blocks.slice(last + 1).some((b) => !b.blank);
  const gap = textBelow ? 0 : Math.min(60, Math.max(0, Math.floor((top - from) / LINE)));
  const lines = Array.from({ length: gap }, () => paragraph.create({ bid: newBid() }));

  const bid = newBid();
  tr = tr.insert(blocks[last] ? blocks[last].pos + blocks[last].size : 0, [...lines, sketch.create({ bid, auto: true, height: Math.max(MIN_ROW, Math.round(box.h + PAD)) })]);
  if (tr.doc.lastChild?.type.name !== 'paragraph') tr = tr.insert(tr.doc.content.size, paragraph.create({ bid: newBid() }));
  // Rows come and go with the ink in them, so text undo shouldn't touch them.
  editor.view.dispatch(tr.setMeta('addToHistory', false));
  return bid;
}

/** Where a row that was removed used to be, so undo and redo can bring it back. */
export interface GoneRow { after: string | null; height: number }

/** Puts a removed row back in its old place. */
export function restoreRow(editor: Editor, bid: string, gone: GoneRow): boolean {
  let at = gone.after ? -1 : 0;
  editor.state.doc.forEach((n, pos) => { if (gone.after && n.attrs.bid === gone.after) at = pos + n.nodeSize; });
  if (at === -1) return false;
  editor.view.dispatch(editor.state.tr.insert(at, editor.schema.nodes.sketch.create({ bid, auto: true, height: gone.height })).setMeta('addToHistory', false));
  return true;
}

/**
 * Drawing rows are exactly as tall as what's in them (plus spare room under the one being worked on)
 * and disappear when it's all gone. Positions must be up to date. Returns whether anything changed.
 */
export function fitRows(editor: Editor, paper: HTMLElement, all: El[], active: string | null, gone: Map<string, GoneRow>): boolean {
  const map = toMap(all);
  const ids = sketchIds(editor);
  const bottoms = new Map<string, number>();
  const before = topBlocks(editor, paper);
  for (const e of all) {
    if (e.detached || !isDrawing(e, ids, map)) continue;
    const row = rowOf(e, map);
    if (!row || !ids.has(row)) continue;
    const b = elBounds(e, map);
    bottoms.set(row, Math.max(bottoms.get(row) ?? -Infinity, b.y + b.h));
  }
  let tr = editor.state.tr;
  // From the bottom up, so positions further up stay right.
  for (let i = before.length - 1; i >= 0; i--) {
    const row = before[i];
    if (row.type !== 'sketch') continue;
    const bottom = bottoms.get(row.bid), now = Math.round(row.bottom - row.top);
    if (bottom === undefined) {
      if (!row.auto) continue;
      gone.set(row.bid, { after: before[i - 1]?.bid ?? null, height: now });
      tr = tr.delete(row.pos, row.pos + row.size);
      continue;
    }
    const height = Math.max(MIN_ROW, Math.round(bottom - row.top + PAD)) + (row.auto && row.bid === active ? SPARE : 0);
    if (row.auto ? Math.abs(height - now) > 1 : height > now) tr = tr.setNodeAttribute(row.pos, 'height', height);
  }
  if (!tr.docChanged) return false;
  editor.view.dispatch(tr.setMeta('addToHistory', false));
  return true;
}

/** Puts the cursor on the line right after a drawing, adding one if text follows directly. */
export function cursorAfter(editor: Editor, bid: string) {
  let at = -1;
  editor.state.doc.forEach((n, pos) => { if (n.attrs.bid === bid) at = pos + n.nodeSize; });
  if (at === -1) return void editor.view.focus();
  const next = editor.state.doc.nodeAt(at);
  let tr = editor.state.tr;
  if (!(next?.type.name === 'paragraph' && next.content.size === 0)) tr = tr.insert(at, editor.schema.nodes.paragraph.create({ bid: newBid() }));
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
  editor.view.focus();
}

/** Puts the cursor where you clicked. Below the last line, empty lines fill the gap down to it. */
export function cursorAt(editor: Editor, paper: HTMLElement, x: number, y: number) {
  const { view } = editor;
  const origin = paper.getBoundingClientRect();
  const blocks = topBlocks(editor, paper);
  const last = blocks.at(-1);
  if (last && y > last.bottom) {
    const n = Math.min(60, Math.max(1, Math.ceil((y - last.bottom) / LINE)));
    const lines = Array.from({ length: n }, () => editor.schema.nodes.paragraph.create({ bid: newBid() }));
    const tr = editor.state.tr.insert(editor.state.doc.content.size, lines);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1)));
    return view.focus();
  }
  const row = blocks.find((b) => b.type === 'sketch' && y >= b.top && y <= b.bottom);
  if (row) return cursorAfter(editor, row.bid);
  // The drawing layer sits over the text while a pen is active: look through it.
  const ink = paper.querySelector<HTMLElement>('.page-ink');
  const was = ink?.style.pointerEvents ?? '';
  if (ink) ink.style.pointerEvents = 'none';
  const box = view.dom.getBoundingClientRect();
  const hit = view.posAtCoords({ left: Math.min(Math.max(origin.left + x, box.left + 4), box.right - 4), top: origin.top + y });
  if (ink) ink.style.pointerEvents = was;
  if (hit) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
  view.focus();
}
