// Agent-friendly drawing: agents describe what to draw (boxes, decisions, arrows between ids)
// and this turns it into board elements, laying out anything that has no coordinates.
import { nanoid } from 'nanoid';
import { COMPONENT_BY_KIND, STICKY_COLORS } from './components';
import { contentBounds, toMap, unionBox, boxOf } from './geometry';
import { wrapText } from './svg';
import { DEFAULT_STYLE, type ConnectorEl, type El, type Op, type Style } from './types';

export interface DrawItem {
  id?: string;
  type: string;
  label?: string;
  text?: string;
  kind?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: string;
  fill?: string;
  from?: string;
  to?: string;
  routing?: 'straight' | 'elbow' | 'curved';
  dashed?: boolean;
  two_way?: boolean;
  no_arrow?: boolean;
  content?: string;
  source?: string;
  children?: string[];
  font_size?: number;
}

export interface DrawOptions {
  direction?: 'down' | 'right';
  near?: string;
}

const TYPE_ALIASES: Record<string, string> = {
  box: 'rect', rectangle: 'rect', process: 'rect', step: 'rect',
  circle: 'ellipse', oval: 'ellipse', start: 'ellipse', end: 'ellipse', terminal: 'ellipse',
  decision: 'diamond', condition: 'diamond',
  note: 'sticky', comment: 'sticky', question: 'sticky',
  arrow: 'connector', line: 'connector', edge: 'connector',
  group: 'frame', container: 'frame',
  md: 'markdown', doc: 'markdown',
};

export const normalizeType = (t: string) => {
  const low = t.toLowerCase().trim();
  if (COMPONENT_BY_KIND[low]) return 'component';
  return TYPE_ALIASES[low] ?? low;
};

const DEFAULT_SIZE: Record<string, [number, number]> = {
  rect: [170, 72], ellipse: [150, 72], diamond: [180, 104], component: [104, 98], sticky: [190, 150],
  text: [220, 40], markdown: [380, 260], mermaid: [440, 320], frame: [420, 300],
};

function styleFor(type: string, item: DrawItem): Style {
  const s: Style = { ...DEFAULT_STYLE };
  if (type === 'diamond') s.fill = '#fef9c3';
  if (type === 'ellipse') s.fill = '#dcfce7';
  if (type === 'sticky') s.fill = STICKY_COLORS[0];
  if (type === 'frame') { s.fill = '#f8fafc'; s.stroke = '#94a3b8'; }
  if (type === 'text') { s.fill = 'none'; s.align = 'left'; }
  if (type === 'connector') s.stroke = '#475569';
  if (item.color) s.stroke = item.color;
  if (item.fill) s.fill = item.fill;
  if (item.dashed) s.dash = 'dashed';
  if (item.font_size) s.fontSize = item.font_size;
  return s;
}

function sizeFor(type: string, item: DrawItem): [number, number] {
  const [dw, dh] = DEFAULT_SIZE[type] ?? [170, 72];
  const w = item.w ?? dw;
  let h = item.h ?? dh;
  const label = item.label ?? item.text ?? '';
  if (!item.h && label && ['rect', 'ellipse', 'diamond', 'sticky', 'text'].includes(type)) {
    const fs = item.font_size ?? 16;
    const lines = wrapText(label, (type === 'diamond' ? w * 0.6 : w) - 16, fs).length;
    const need = lines * fs * 1.3 + (type === 'diamond' ? 56 : type === 'text' ? 12 : 28);
    h = Math.max(h, need);
  }
  return [w, h];
}

export interface DrawResult {
  ops: Op[];
  ids: Record<string, string>; // the agent's refs → real element ids
  created: El[];
}

export function buildDraw(existing: El[], items: DrawItem[], opts: DrawOptions = {}): DrawResult {
  const now = Date.now();
  const existingMap = toMap(existing);
  const refs: Record<string, string> = {};
  const nodes: El[] = [];
  const connectorItems: DrawItem[] = [];
  const frames: { el: El; children: string[] }[] = [];
  const unplaced: El[] = [];

  for (const item of items) {
    const type = normalizeType(item.type);
    if (type === 'connector') { connectorItems.push(item); continue; }
    const id = item.id && !existingMap.has(item.id) ? sanitizeId(item.id) : nanoid(8);
    if (item.id) refs[item.id] = id;
    const [w, h] = sizeFor(type, item);
    const base = { id, x: item.x ?? 0, y: item.y ?? 0, w, h, style: styleFor(type, item), label: item.label ?? item.text, author: 'agent' as const, updatedAt: now };
    let el: El;
    if (type === 'component') {
      const kind = COMPONENT_BY_KIND[item.kind ?? ''] ? item.kind! : COMPONENT_BY_KIND[item.type.toLowerCase()] ? item.type.toLowerCase() : 'service';
      el = { ...base, type: 'component', kind };
    } else if (type === 'markdown') {
      el = { ...base, type: 'markdown', content: item.content ?? item.text ?? item.label ?? '', label: undefined };
    } else if (type === 'mermaid') {
      el = { ...base, type: 'mermaid', source: item.source ?? item.text ?? '', label: undefined };
    } else if (['rect', 'ellipse', 'diamond', 'text', 'sticky', 'frame'].includes(type)) {
      el = { ...base, type: type as 'rect' };
    } else {
      throw new Error(`Unknown element type "${item.type}". Use box, ellipse, decision, text, sticky, frame, component, markdown, mermaid or arrow.`);
    }
    if (type === 'frame' && item.children?.length) frames.push({ el, children: item.children });
    else if (item.x === undefined || item.y === undefined) unplaced.push(el);
    nodes.push(el);
  }

  const resolve = (ref?: string) => (ref ? refs[ref] ?? (existingMap.has(ref) ? ref : undefined) : undefined);

  const connectors: ConnectorEl[] = connectorItems.map((item) => {
    const s = resolve(item.from), t = resolve(item.to);
    if (item.from && !s) throw new Error(`Arrow "from" refers to unknown id "${item.from}".`);
    if (item.to && !t) throw new Error(`Arrow "to" refers to unknown id "${item.to}".`);
    const id = item.id && !existingMap.has(item.id) ? sanitizeId(item.id) : nanoid(8);
    if (item.id) refs[item.id] = id;
    return {
      id, type: 'connector', x: 0, y: 0, w: 0, h: 0, style: styleFor('connector', item), label: item.label ?? item.text,
      author: 'agent', updatedAt: now,
      start: { x: item.x ?? 0, y: item.y ?? 0, elementId: s },
      end: { x: (item.x ?? 0) + (item.w ?? 120), y: (item.y ?? 0) + (item.h ?? 0), elementId: t },
      routing: item.routing ?? 'elbow',
      startArrow: item.two_way ? 'arrow' : 'none',
      endArrow: item.no_arrow ? 'none' : 'arrow',
    };
  });

  if (unplaced.length) layout(unplaced, connectors, existing, nodes, opts);

  // Frames wrap their children once everything has a position.
  const all = new Map([...existing, ...nodes].map((e) => [e.id, e]));
  for (const f of frames) {
    const kids = f.children.map((c) => all.get(resolve(c) ?? '')).filter(Boolean) as El[];
    const b = unionBox(kids.map(boxOf));
    if (b) Object.assign(f.el, { x: b.x - 32, y: b.y - 36, w: b.w + 64, h: b.h + 68 });
  }

  // Frames go to the back so they never cover their contents.
  const frameEls = nodes.filter((n) => n.type === 'frame');
  const created = [...nodes, ...connectors];
  const ops: Op[] = created.map((element) => ({ op: 'upsert', element }));
  if (frameEls.length) ops.push({ op: 'back', ids: frameEls.map((f) => f.id) });
  return { ops, ids: refs, created };
}

function sanitizeId(id: string) {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || nanoid(8);
}

/**
 * Layered layout. Each node goes one rank below the first node that points to it, so a
 * shortcut and a detour into the same step sit side by side instead of the shortcut's
 * arrow running through the detour. Children are centred under their parents.
 */
function layout(unplaced: El[], connectors: ConnectorEl[], existing: El[], allNew: El[], opts: DrawOptions) {
  const dir = opts.direction ?? 'down';
  const ids = new Set(unplaced.map((n) => n.id));
  const out = new Map<string, string[]>();
  const inn = new Map<string, string[]>();
  for (const c of connectors) {
    const s = c.start.elementId, t = c.end.elementId;
    if (!s || !t || !ids.has(s) || !ids.has(t) || s === t) continue;
    out.set(s, [...(out.get(s) ?? []), t]);
    inn.set(t, [...(inn.get(t) ?? []), s]);
  }
  const hasEdges = out.size > 0;

  // Breadth-first ranks from the nodes nothing points to.
  const rank = new Map<string, number>();
  const bfs = (starts: El[]) => {
    const queue = starts.map((n) => n.id);
    for (const id of queue) if (!rank.has(id)) rank.set(id, 0);
    for (let i = 0; i < queue.length; i++) {
      for (const t of out.get(queue[i]) ?? []) {
        if (rank.has(t)) continue;
        rank.set(t, rank.get(queue[i])! + 1);
        queue.push(t);
      }
    }
  };
  bfs(unplaced.filter((n) => !inn.get(n.id)?.length));
  for (const n of unplaced) if (!rank.has(n.id)) bfs([n]); // loops with no entry point

  let ranks: El[][] = [];
  for (const n of unplaced) (ranks[rank.get(n.id)!] ??= []).push(n);
  ranks = ranks.filter(Boolean);
  // Unconnected items: a tidy grid instead of one very long row.
  if (!hasEdges && ranks[0]?.length > 5) {
    const cols = Math.ceil(Math.sqrt(ranks[0].length * 1.6));
    const all = ranks[0];
    ranks = [];
    for (let i = 0; i < all.length; i += cols) ranks.push(all.slice(i, i + cols));
  }

  const gapMain = 90, gapCross = 70;
  const crossSize = (n: El) => (dir === 'down' ? n.w : n.h);
  const mainSize = (n: El) => (dir === 'down' ? n.h : n.w);
  const crossCenter = new Map<string, number>();

  ranks.forEach((row, ri) => {
    const desired = new Map<string, number>();
    if (ri > 0) {
      for (const n of row) {
        const ps = (inn.get(n.id) ?? []).map((p) => crossCenter.get(p)).filter((v): v is number => v !== undefined);
        if (ps.length) desired.set(n.id, ps.reduce((a, b) => a + b, 0) / ps.length);
      }
      row.sort((a, b) => (desired.get(a.id) ?? Infinity) - (desired.get(b.id) ?? Infinity));
    }
    // Place left to right, as close to the desired centre as spacing allows.
    let right = -Infinity;
    const placed: { n: El; c: number }[] = [];
    for (const n of row) {
      const size = crossSize(n);
      const want = desired.get(n.id);
      const left = want === undefined ? (right === -Infinity ? 0 : right + gapCross) : Math.max(want - size / 2, right + gapCross);
      placed.push({ n, c: left + size / 2 });
      right = left + size;
    }
    // Shift the row so it sits centred under its parents overall.
    const withWant = placed.filter((p) => desired.has(p.n.id));
    const shift = withWant.length
      ? withWant.reduce((a, p) => a + desired.get(p.n.id)! - p.c, 0) / withWant.length
      : -(placed[0].c - crossSize(placed[0].n) / 2 + right) / 2;
    for (const p of placed) crossCenter.set(p.n.id, p.c + shift);
  });

  // Origin: next to the anchor element if given, else to the right of everything else.
  const others = [...existing, ...allNew.filter((n) => !ids.has(n.id) && n.type !== 'frame')];
  const near = opts.near ? existing.find((e) => e.id === opts.near) : undefined;
  const minCross = Math.min(...unplaced.map((n) => crossCenter.get(n.id)! - crossSize(n) / 2));
  const maxCross = Math.max(...unplaced.map((n) => crossCenter.get(n.id)! + crossSize(n) / 2));
  const bounds = near ? boxOf(near) : contentBounds(others);
  let ox = 0, oy = 0;
  if (bounds) {
    if (near && dir === 'down') { ox = bounds.x + bounds.w / 2 - (maxCross - minCross) / 2; oy = bounds.y + bounds.h + 120; }
    else if (near) { ox = bounds.x + bounds.w + 120; oy = bounds.y; }
    else { ox = bounds.x + bounds.w + 160; oy = bounds.y; }
  }

  let main = 0;
  for (const row of ranks) {
    const thick = Math.max(...row.map(mainSize));
    for (const n of row) {
      const cross = crossCenter.get(n.id)! - crossSize(n) / 2 - minCross;
      const offMain = (thick - mainSize(n)) / 2;
      if (dir === 'down') { n.x = ox + cross; n.y = oy + main + offMain; }
      else { n.x = ox + main + offMain; n.y = oy + cross; }
    }
    main += thick + gapMain;
  }
}

/** A free spot for a w×h note next to `el`: right, then left, below, above, moving out until clear. */
export function freeSpotNear(els: El[], el: El, w: number, h: number): { x: number; y: number } {
  const solid = els.filter((e) => e.type !== 'connector' && e.type !== 'frame' && e.id !== el.id).map(boxOf);
  const clear = (x: number, y: number) => !solid.some((b) => x < b.x + b.w + 16 && x + w + 16 > b.x && y < b.y + b.h + 16 && y + h + 16 > b.y);
  for (let step = 0; step < 12; step++) {
    const off = 40 + step * 60;
    const tries = [
      { x: el.x + el.w + off, y: el.y },
      { x: el.x - w - off, y: el.y },
      { x: el.x + el.w / 2 - w / 2, y: el.y + el.h + off },
      { x: el.x + el.w / 2 - w / 2, y: el.y - h - off },
      { x: el.x + el.w + off, y: el.y + step * 60 },
    ];
    const ok = tries.find((t) => clear(t.x, t.y));
    if (ok) return ok;
  }
  return { x: el.x + el.w + 40, y: el.y };
}

export interface UpdateItem {
  id: string;
  label?: string;
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: string;
  fill?: string;
  kind?: string;
  content?: string;
  source?: string;
  from?: string;
  to?: string;
  routing?: 'straight' | 'elbow' | 'curved';
  dashed?: boolean;
  font_size?: number;
}

export function buildUpdates(existing: El[], updates: UpdateItem[]): { ops: Op[]; missing: string[] } {
  const map = toMap(existing);
  const ops: Op[] = [];
  const missing: string[] = [];
  for (const u of updates) {
    const cur = map.get(u.id);
    if (!cur) { missing.push(u.id); continue; }
    const el: El = structuredClone(cur);
    if (u.label !== undefined || u.text !== undefined) {
      if (el.type === 'markdown') el.content = u.text ?? u.label ?? el.content;
      else el.label = u.label ?? u.text;
    }
    for (const k of ['x', 'y', 'w', 'h'] as const) if (u[k] !== undefined) el[k] = u[k]!;
    if (u.color) el.style.stroke = u.color;
    if (u.fill) el.style.fill = u.fill;
    if (u.dashed !== undefined) el.style.dash = u.dashed ? 'dashed' : 'solid';
    if (u.font_size) el.style.fontSize = u.font_size;
    if (el.type === 'component' && u.kind) el.kind = u.kind;
    if (el.type === 'markdown' && u.content !== undefined) el.content = u.content;
    if (el.type === 'mermaid' && u.source !== undefined) el.source = u.source;
    if (el.type === 'connector') {
      if (u.from && map.has(u.from)) el.start = { ...el.start, elementId: u.from };
      if (u.to && map.has(u.to)) el.end = { ...el.end, elementId: u.to };
      if (u.routing) el.routing = u.routing;
    }
    el.updatedAt = Date.now();
    ops.push({ op: 'upsert', element: el });
  }
  return { ops, missing };
}
