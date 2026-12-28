// Geometry: bounds, where connectors attach to shapes, and connector routes.
import getStroke from 'perfect-freehand';
import type { ConnectorEl, El, PathEl } from './types';

export interface Pt { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export type Side = 'left' | 'right' | 'top' | 'bottom';

export type ElMap = Map<string, El>;

export const toMap = (els: El[]): ElMap => new Map(els.map((e) => [e.id, e]));

export const isBindable = (el: El) => el.type !== 'connector' && el.type !== 'path';

export const center = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export function boxOf(el: El): Box {
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}

export function elBounds(el: El, map: ElMap): Box {
  if (el.type === 'connector') {
    const r = routeConnector(el, map);
    return pointsBox(r.points);
  }
  return boxOf(el);
}

export function pointsBox(pts: Pt[]): Box {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) {
    x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y);
  }
  if (!isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  const pts = boxes.flatMap((b) => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }]);
  return pointsBox(pts);
}

export function contentBounds(els: El[]): Box | null {
  const map = toMap(els);
  return unionBox(els.map((e) => elBounds(e, map)));
}

export const boxContains = (outer: Box, inner: Box) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export const boxHasPoint = (b: Box, p: Pt, pad = 0) =>
  p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;

/** Where a line from the element's centre toward `toward` crosses its outline. */
export function boundaryPoint(el: El, toward: Pt): Pt {
  const c = center(boxOf(el));
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return c;
  const rx = Math.max(el.w / 2, 1), ry = Math.max(el.h / 2, 1);
  let t: number;
  if (el.type === 'ellipse') t = 1 / Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2);
  else if (el.type === 'diamond') t = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
  else t = Math.min(Math.abs(dx) > 1e-6 ? rx / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? ry / Math.abs(dy) : Infinity);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export function sideToward(el: El, toward: Pt): Side {
  const c = center(boxOf(el));
  const nx = (toward.x - c.x) / Math.max(el.w / 2, 1);
  const ny = (toward.y - c.y) / Math.max(el.h / 2, 1);
  if (Math.abs(nx) >= Math.abs(ny)) return nx >= 0 ? 'right' : 'left';
  return ny >= 0 ? 'bottom' : 'top';
}

export function sideAnchor(el: El, side: Side): Pt {
  const { x, y, w, h } = el;
  switch (side) {
    case 'left': return { x, y: y + h / 2 };
    case 'right': return { x: x + w, y: y + h / 2 };
    case 'top': return { x: x + w / 2, y };
    case 'bottom': return { x: x + w / 2, y: y + h };
  }
}

const SIDE_DIR: Record<Side, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

export interface Route {
  points: Pt[]; // polyline (for curves: start, c1, c2, end)
  d: string;
  start: Pt;
  end: Pt;
  startAngle: number; // direction the line leaves the start, pointing back out of it
  endAngle: number; // direction the line arrives at the end
  mid: Pt;
}

function bound(map: ElMap, id?: string): El | undefined {
  if (!id) return undefined;
  const el = map.get(id);
  return el && isBindable(el) ? el : undefined;
}

/** Several arrows between the same two shapes get side-by-side lanes instead of overlapping. */
function laneOffset(c: ConnectorEl, map: ElMap): number {
  const a = c.start.elementId, b = c.end.elementId;
  if (!a || !b || a === b) return 0;
  const siblings: string[] = [];
  for (const el of map.values()) {
    if (el.type !== 'connector') continue;
    const x = el.start.elementId, y = el.end.elementId;
    if ((x === a && y === b) || (x === b && y === a)) siblings.push(el.id);
  }
  if (siblings.length < 2) return 0;
  siblings.sort();
  return (siblings.indexOf(c.id) - (siblings.length - 1) / 2) * 22;
}

const shiftAlong = (p: Pt, side: Side, d: number): Pt => (side === 'left' || side === 'right' ? { x: p.x, y: p.y + d } : { x: p.x + d, y: p.y });

export function routeConnector(c: ConnectorEl, map: ElMap): Route {
  const sEl = bound(map, c.start.elementId);
  const eEl = bound(map, c.end.elementId);
  const sRef = sEl ? center(boxOf(sEl)) : { x: c.start.x, y: c.start.y };
  const eRef = eEl ? center(boxOf(eEl)) : { x: c.end.x, y: c.end.y };
  const lane = sEl && eEl ? laneOffset(c, map) : 0;

  if (c.routing === 'straight') {
    let s = sEl ? boundaryPoint(sEl, eRef) : sRef;
    let e = eEl ? boundaryPoint(eEl, sRef) : eRef;
    if (lane) {
      // Offset perpendicular to the line, measured the same way whichever way the arrow points.
      const [p, q] = c.start.elementId! < c.end.elementId! ? [sRef, eRef] : [eRef, sRef];
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const n = { x: -(q.y - p.y) / len, y: (q.x - p.x) / len };
      s = { x: s.x + n.x * lane, y: s.y + n.y * lane };
      e = { x: e.x + n.x * lane, y: e.y + n.y * lane };
    }
    return finishPolyline([s, e]);
  }

  // Elbow and curved lines leave from the middle of the side that faces the other end.
  const sSide: Side = sEl ? sideToward(sEl, eRef) : dominantSide(sRef, eRef);
  const eSide: Side = eEl ? sideToward(eEl, sRef) : dominantSide(eRef, sRef);
  const s = sEl ? shiftAlong(sideAnchor(sEl, sSide), sSide, lane) : sRef;
  const e = eEl ? shiftAlong(sideAnchor(eEl, eSide), eSide, lane) : eRef;

  if (c.routing === 'curved') {
    const dist = Math.hypot(e.x - s.x, e.y - s.y);
    const k = Math.max(30, dist / 2.5);
    const c1 = { x: s.x + SIDE_DIR[sSide].x * k, y: s.y + SIDE_DIR[sSide].y * k };
    const c2 = { x: e.x + SIDE_DIR[eSide].x * k, y: e.y + SIDE_DIR[eSide].y * k };
    const mid = cubicAt(s, c1, c2, e, 0.5);
    return {
      points: [s, c1, c2, e],
      d: `M ${s.x} ${s.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${e.x} ${e.y}`,
      start: s, end: e,
      startAngle: Math.atan2(s.y - c1.y, s.x - c1.x),
      endAngle: Math.atan2(e.y - c2.y, e.x - c2.x),
      mid,
    };
  }

  const sH = sSide === 'left' || sSide === 'right';
  const eH = eSide === 'left' || eSide === 'right';
  let pts: Pt[];
  if (sH && eH) {
    const mx = (s.x + e.x) / 2;
    pts = [s, { x: mx, y: s.y }, { x: mx, y: e.y }, e];
  } else if (!sH && !eH) {
    const my = (s.y + e.y) / 2;
    pts = [s, { x: s.x, y: my }, { x: e.x, y: my }, e];
  } else if (sH) {
    pts = [s, { x: e.x, y: s.y }, e];
  } else {
    pts = [s, { x: s.x, y: e.y }, e];
  }
  return finishPolyline(dedupe(pts), 10);
}

function dominantSide(from: Pt, to: Pt): Side {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'bottom' : 'top';
}

function dedupe(pts: Pt[]): Pt[] {
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.5);
}

function finishPolyline(pts: Pt[], radius = 0): Route {
  if (pts.length < 2) pts = [pts[0], pts[0]];
  const n = pts.length;
  const a = pts[n - 2], b = pts[n - 1];
  return {
    points: pts,
    d: radius ? roundedPath(pts, radius) : pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' '),
    start: pts[0],
    end: b,
    startAngle: Math.atan2(pts[0].y - pts[1].y, pts[0].x - pts[1].x),
    endAngle: Math.atan2(b.y - a.y, b.x - a.x),
    mid: polylineMid(pts),
  };
}

function roundedPath(pts: Pt[], r: number): string {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], prev = pts[i - 1], next = pts[i + 1];
    const l1 = Math.hypot(p.x - prev.x, p.y - prev.y), l2 = Math.hypot(next.x - p.x, next.y - p.y);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const a = { x: p.x + ((prev.x - p.x) / l1) * rr, y: p.y + ((prev.y - p.y) / l1) * rr };
    const b = { x: p.x + ((next.x - p.x) / l2) * rr, y: p.y + ((next.y - p.y) / l2) * rr };
    d += ` L ${a.x} ${a.y} Q ${p.x} ${p.y} ${b.x} ${b.y}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L ${last.x} ${last.y}`;
}

function polylineMid(pts: Pt[]): Pt {
  const lens = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  let half = lens.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i] || i === lens.length - 1) {
      const t = lens[i] ? half / lens[i] : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
    }
    half -= lens[i];
  }
  return pts[0];
}

function cubicAt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** A filled triangle whose tip sits at `tip`, pointing along `angle`. */
export function arrowHead(tip: Pt, angle: number, size: number): string {
  const spread = 0.42;
  const p1 = { x: tip.x - size * Math.cos(angle - spread), y: tip.y - size * Math.sin(angle - spread) };
  const p2 = { x: tip.x - size * Math.cos(angle + spread), y: tip.y - size * Math.sin(angle + spread) };
  return `M ${tip.x} ${tip.y} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} Z`;
}

/** Topmost element that a connector end dropped at `p` should attach to. */
export function findBindTarget(els: El[], p: Pt, exclude: Set<string>, pad = 6): El | undefined {
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i];
    if (!isBindable(el) || exclude.has(el.id)) continue;
    if (el.type === 'frame') {
      // Frames only catch connectors near their edge, so you can still attach to shapes inside them.
      const b = boxOf(el);
      const inner = { x: b.x + 14, y: b.y + 14, w: b.w - 28, h: b.h - 28 };
      if (boxHasPoint(b, p, pad) && !boxHasPoint(inner, p)) return el;
      continue;
    }
    if (boxHasPoint(boxOf(el), p, pad)) return el;
  }
  return undefined;
}

// ---- Freehand ------------------------------------------------------------

export function freehandPath(el: PathEl): string {
  const hasPressure = el.points.some((p) => p[2] !== 0.5);
  if ((el.style.opacity ?? 1) < 1) {
    // Highlighter: an even, flat stroke.
    return outlineToPath(getStroke(el.points, { size: el.style.strokeWidth, thinning: 0, smoothing: 0.6, streamline: 0.5, simulatePressure: false, last: true }));
  }
  const outline = getStroke(el.points, {
    size: el.style.strokeWidth * 2.2 + 1,
    thinning: hasPressure ? 0.6 : 0.45,
    smoothing: 0.55,
    streamline: 0.45,
    simulatePressure: !hasPressure,
    last: true,
  });
  return outlineToPath(outline);
}

function outlineToPath(pts: number[][]): string {
  if (!pts.length) return '';
  const avg = (a: number, b: number) => (a + b) / 2;
  let d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)} Q`;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    d += ` ${x0.toFixed(2)} ${y0.toFixed(2)} ${avg(x0, x1).toFixed(2)} ${avg(y0, y1).toFixed(2)}`;
  }
  return d + ' Z';
}

// ---- Transforms -----------------------------------------------------------

export function translated(el: El, dx: number, dy: number): El {
  if (el.type === 'connector') {
    return {
      ...el,
      start: el.start.elementId ? el.start : { x: el.start.x + dx, y: el.start.y + dy },
      end: el.end.elementId ? el.end : { x: el.end.x + dx, y: el.end.y + dy },
    };
  }
  return { ...el, x: el.x + dx, y: el.y + dy };
}

export function resized(el: El, box: Box): El {
  if (el.type === 'path') {
    const sx = el.w ? box.w / el.w : 1, sy = el.h ? box.h / el.h : 1;
    return { ...el, ...box, points: el.points.map(([x, y, p]) => [x * sx, y * sy, p]) };
  }
  return { ...el, ...box };
}

/** The point a mark on a page is pinned by: its left edge near the top, or for arrows, a free end. */
export function pinPoint(el: El, map: ElMap): Pt {
  if (el.type === 'connector') {
    if (!el.start.elementId) return { x: el.start.x, y: el.start.y };
    if (!el.end.elementId) return { x: el.end.x, y: el.end.y };
    return routeConnector(el, map).start;
  }
  // Near the top, where a note's first line or a stroke's start sits beside the text.
  return { x: el.x, y: el.y + Math.min(el.h / 2, 18) };
}
