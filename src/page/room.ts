// Making room for drawings. Ink over text is an annotation and ink in a margin is a margin note,
// but ink in empty space takes up rows of its own: the text below moves down, and typing carries
// on underneath, like alternating between sketching and writing on paper.
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { elBounds, toMap, type Box } from '../../shared/geometry';
import type { El } from '../../shared/types';
import { newBid } from '../../shared/doc';
import { zoneOf, type Measured } from './anchors';

/** Space kept under a drawing, and the height of one empty line. */
const PAD = 16, MIN_ROW = 40, LINE = 35;
/** Drawings closer together than this belong to the same row. */
const NEAR = 120;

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

const union = (bs: Box[]): Box => {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};

/** Splits newly drawn ink into drawings: strokes that touch or nearly touch vertically go together. */
export function clusters(els: El[], all: El[]): El[][] {
  const map = toMap(all);
  const out: { els: El[]; bottom: number }[] = [];
  for (const e of [...els].sort((a, b) => elBounds(a, map).y - elBounds(b, map).y)) {
    const b = elBounds(e, map), last = out.at(-1);
    if (last && b.y <= last.bottom + 36) { last.els.push(e); last.bottom = Math.max(last.bottom, b.y + b.h); }
    else out.push({ els: [e], bottom: b.y + b.h });
  }
  return out.map((c) => c.els);
}

/**
 * Makes a row for a drawing where it was drawn (or stretches the drawing row just above it), so the
 * ink itself never moves. Returns the row's block id.
 */
export function claimRow(editor: Editor, paper: HTMLElement, group: El[], all: El[]): string {
  const box = union(group.map((e) => elBounds(e, toMap(all))));
  const need = box.y + box.h + PAD, mid = box.y + box.h / 2;
  const blocks = topBlocks(editor, paper);
  let prev = -1;
  blocks.forEach((b, i) => { if (!b.blank && (b.top + b.bottom) / 2 < mid) prev = i; });
  const above = blocks[prev] as TopBlock | undefined;
  let tr = editor.state.tr;
  // Empty lines the drawing covers are used up by it.
  const covered: TopBlock[] = [];
  for (let i = prev + 1; i < blocks.length && blocks[i].blank && blocks[i].top < need; i++) covered.push(blocks[i]);
  for (const b of covered.reverse()) tr = tr.delete(b.pos, b.pos + b.size);

  let bid: string;
  if (above?.auto && box.y - above.bottom < NEAR) {
    bid = above.bid;
    tr = tr.setNodeAttribute(above.pos, 'height', Math.round(need - above.top));
  } else {
    bid = newBid();
    const top = above?.bottom ?? blocks[0]?.top ?? 0;
    const row = editor.schema.nodes.sketch.create({ bid, auto: true, height: Math.max(MIN_ROW, Math.round(need - top)) });
    tr = tr.insert(above ? above.pos + above.size : 0, row);
  }
  if (tr.doc.lastChild?.type.name !== 'paragraph') tr = tr.insert(tr.doc.content.size, editor.schema.nodes.paragraph.create({ bid: newBid() }));
  // Rows come and go with the ink in them, so text undo shouldn't touch them.
  editor.view.dispatch(tr.setMeta('addToHistory', false));

  const at = topBlocks(editor, paper).find((b) => b.bid === bid);
  if (at && Math.abs(need - at.bottom) > 1) setHeight(editor, at, need - at.top);
  return bid;
}

function setHeight(editor: Editor, row: TopBlock, height: number) {
  editor.view.dispatch(editor.state.tr.setNodeAttribute(row.pos, 'height', Math.max(MIN_ROW, Math.round(height))).setMeta('addToHistory', false));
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

/** Drawing rows shrink and grow with their ink and disappear when it's all gone. */
export function fitRows(editor: Editor, paper: HTMLElement, all: El[], m: Measured, gone: Map<string, GoneRow>): boolean {
  const map = toMap(all);
  const live = all.filter((e) => !e.detached);
  const zones = new Map(live.map((e) => [e.id, zoneOf(e, m, map)]));
  let changed = false;
  for (const { bid } of topBlocks(editor, paper).filter((b) => b.type === 'sketch')) {
    // Look the row up again each time: an earlier change may have moved it.
    const row = topBlocks(editor, paper).find((b) => b.bid === bid);
    if (!row) continue;
    const ink = live.filter((e) => { const z = zones.get(e.id)!; return e.anchor?.blockId === bid || (z.in === 'sketch' && z.id === bid); });
    if (!ink.length) {
      if (!row.auto) continue;
      const blocks = topBlocks(editor, paper);
      gone.set(bid, { after: blocks[blocks.findIndex((b) => b.bid === bid) - 1]?.bid ?? null, height: Math.round(row.bottom - row.top) });
      editor.view.dispatch(editor.state.tr.delete(row.pos, row.pos + row.size).setMeta('addToHistory', false));
      changed = true;
      continue;
    }
    const b = union(ink.map((e) => elBounds(e, map)));
    // Ink positions were measured before this pass, so compare with the row as measured then.
    const before = m.blocks.get(bid) ?? row;
    const height = Math.max(MIN_ROW, Math.round(b.y + b.h + PAD - before.top));
    const now = Math.round(row.bottom - row.top);
    if (row.auto ? Math.abs(height - now) > 1 : height > now) { setHeight(editor, row, height); changed = true; }
  }
  return changed;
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
