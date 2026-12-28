// Turns a page into text an agent can reason about: what is on the board, how it is
// connected, every path through the flow, and the gaps in it (missing branches, dead ends).
import { componentKind } from './components';
import { boxContains, boxOf, toMap } from './geometry';
import type { ConnectorEl, El, Page } from './types';

const nodeTypes = new Set(['rect', 'ellipse', 'diamond', 'component', 'sticky', 'text', 'markdown', 'mermaid', 'frame']);

function nameOf(el: El | undefined): string {
  if (!el) return '(missing)';
  const label = (el.label ?? '').trim().replace(/\s+/g, ' ');
  if (el.type === 'component') return label || componentKind(el.kind).name;
  if (el.type === 'markdown') return label || firstLine(el.content) || 'markdown block';
  if (el.type === 'mermaid') return label || 'mermaid diagram';
  return label || `${el.type} ${el.id}`;
}

function firstLine(s: string) {
  return s.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 60) ?? '';
}

const q = (s: string) => `"${s}"`;
const round = (n: number) => Math.round(n);

function shapeWord(el: El): string {
  switch (el.type) {
    case 'rect': return 'box';
    case 'ellipse': return 'ellipse';
    case 'diamond': return 'decision (diamond)';
    case 'component': return `component: ${componentKind(el.kind).name}`;
    case 'sticky': return 'sticky note';
    case 'text': return 'text';
    case 'frame': return 'frame';
    default: return el.type;
  }
}

export interface FlowReport {
  starts: El[];
  ends: El[];
  paths: string[][];
  truncated: boolean;
  warnings: string[];
  decisions: { el: El; branches: { label: string; to: El | undefined }[] }[];
}

export function analyzeFlow(page: Page): FlowReport {
  const map = toMap(page.elements);
  const conns = page.elements.filter((e): e is ConnectorEl => e.type === 'connector');
  const nodes = page.elements.filter((e) => nodeTypes.has(e.type) && e.type !== 'frame');
  const out = new Map<string, ConnectorEl[]>();
  const inc = new Map<string, ConnectorEl[]>();
  const warnings: string[] = [];

  for (const c of conns) {
    const s = c.start.elementId && map.get(c.start.elementId);
    const t = c.end.elementId && map.get(c.end.elementId);
    // Dashed arrows are dependencies or async links (e.g. "calls Stripe"), not steps in the flow.
    if (c.style.dash !== 'solid') continue;
    if (!s || !t) {
      const which = !s && !t ? 'both ends' : !s ? 'its start' : 'its end';
      const other = s ? ` (from ${q(nameOf(s))})` : t ? ` (to ${q(nameOf(t))})` : '';
      warnings.push(`Arrow [${c.id}]${c.label ? ` ${q(c.label)}` : ''} has ${which} not attached to anything${other}.`);
      continue;
    }
    // A two-way arrow counts as an edge in both directions.
    const add = (from: string, to: string) => {
      out.set(from, [...(out.get(from) ?? []), c]);
      inc.set(to, [...(inc.get(to) ?? []), c]);
    };
    if (c.endArrow === 'arrow' || c.startArrow !== 'arrow') add(s.id, t.id);
    if (c.startArrow === 'arrow') add(t.id, s.id);
  }

  const target = (c: ConnectorEl, from: string) => (c.start.elementId === from ? c.end.elementId : c.start.elementId);

  const connected = nodes.filter((n) => out.has(n.id) || inc.has(n.id));
  const starts = connected.filter((n) => !inc.has(n.id));
  const ends = connected.filter((n) => !out.has(n.id));

  const decisions = connected
    .filter((n) => n.type === 'diamond')
    .map((el) => ({
      el,
      branches: (out.get(el.id) ?? []).map((c) => ({ label: (c.label ?? '').trim(), to: map.get(target(c, el.id) ?? '') })),
    }));

  for (const d of decisions) {
    if (d.branches.length < 2) warnings.push(`Decision ${q(nameOf(d.el))} has ${d.branches.length} outgoing branch${d.branches.length === 1 ? '' : 'es'}; a decision usually needs at least two (e.g. yes / no).`);
    const unlabeled = d.branches.filter((b) => !b.label);
    if (unlabeled.length && d.branches.length > 1) warnings.push(`Decision ${q(nameOf(d.el))} has ${unlabeled.length} unlabeled branch${unlabeled.length > 1 ? 'es' : ''} (to ${unlabeled.map((b) => q(nameOf(b.to))).join(', ')}).`);
  }
  for (const e of ends) if (e.type === 'diamond') warnings.push(`Decision ${q(nameOf(e))} is a dead end: nothing leaves it.`);

  // Enumerate simple paths from each start. Cycles are reported, not followed.
  const MAX_PATHS = 60;
  const paths: string[][] = [];
  let truncated = false;
  const cycles = new Set<string>();
  const fmt = (trail: string[], labels: string[]) => trail.map((t, i) => (labels[i] ? `(${labels[i]}) ` : '') + nameOf(map.get(t)));
  const walk = (id: string, trail: string[], labels: string[]) => {
    if (paths.length >= MAX_PATHS) { truncated = true; return; }
    const edges = out.get(id) ?? [];
    if (!edges.length) { paths.push(fmt(trail, labels)); return; }
    for (const c of edges) {
      const next = target(c, id);
      if (!next) continue;
      const lab = (c.label ?? '').trim();
      if (trail.includes(next)) {
        cycles.add(`${nameOf(map.get(id))} → ${nameOf(map.get(next))}`);
        paths.push([...fmt([...trail, next], [...labels, lab]), '↺ loops back']);
        continue;
      }
      walk(next, [...trail, next], [...labels, lab]);
    }
  };
  for (const s of starts) walk(s.id, [s.id], ['']);
  // A flow that is one big loop has no start; walk it from any node so it still shows up.
  if (!starts.length && connected.length) walk(connected[0].id, [connected[0].id], ['']);
  for (const c of cycles) warnings.push(`Loop: ${c} goes back to an earlier step. Check it has an exit.`);

  const linked = new Set(conns.flatMap((c) => [c.start.elementId, c.end.elementId]));
  const loose = nodes.filter((n) => !linked.has(n.id) && ['rect', 'ellipse', 'diamond', 'component'].includes(n.type));
  if (loose.length && connected.length) warnings.push(`Not connected to the flow: ${loose.map((n) => q(nameOf(n))).join(', ')}.`);

  return { starts, ends, paths, truncated, warnings, decisions };
}

/** A readable description of the whole page for an agent. */
export function describePage(page: Page): string {
  const els = page.elements;
  const map = toMap(els);
  const frames = els.filter((e) => e.type === 'frame');
  const frameOf = (el: El) => frames.find((f) => f.id !== el.id && boxContains(boxOf(f), boxOf(el)));
  const L: string[] = [];

  L.push(`# ${page.icon} ${page.title}`);
  L.push(`page_id: ${page.id} · version ${page.version} · ${els.length} elements`);
  if (!els.length) {
    L.push('', 'The board is empty.');
    return L.join('\n');
  }
  L.push('Coordinates are board units; x grows right, y grows down. [ids] can be passed to update_elements / delete_elements.');

  const shapes = els.filter((e) => ['rect', 'ellipse', 'diamond', 'component'].includes(e.type));
  if (shapes.length) {
    L.push('', `## Shapes (${shapes.length})`);
    for (const s of shapes) {
      const f = frameOf(s);
      L.push(`- [${s.id}] ${shapeWord(s)} ${q(nameOf(s))} at (${round(s.x)}, ${round(s.y)}) ${round(s.w)}×${round(s.h)}${f ? ` · inside frame ${q(nameOf(f))}` : ''}${s.author === 'agent' ? ' · drawn by agent' : ''}`);
    }
  }

  if (frames.length) {
    L.push('', `## Frames / groups (${frames.length})`);
    for (const f of frames) {
      const inside = els.filter((e) => e.id !== f.id && e.type !== 'connector' && boxContains(boxOf(f), boxOf(e)));
      L.push(`- [${f.id}] ${q(nameOf(f))} at (${round(f.x)}, ${round(f.y)}) ${round(f.w)}×${round(f.h)} contains: ${inside.map((e) => q(nameOf(e))).join(', ') || 'nothing'}`);
    }
  }

  const conns = els.filter((e): e is ConnectorEl => e.type === 'connector');
  if (conns.length) {
    L.push('', `## Connections (${conns.length})`);
    for (const c of conns) {
      const s = c.start.elementId ? map.get(c.start.elementId) : undefined;
      const t = c.end.elementId ? map.get(c.end.elementId) : undefined;
      const sName = s ? `${q(nameOf(s))} [${s.id}]` : `point (${round(c.start.x)}, ${round(c.start.y)})`;
      const tName = t ? `${q(nameOf(t))} [${t.id}]` : `point (${round(c.end.x)}, ${round(c.end.y)})`;
      const arrow = c.startArrow === 'arrow' && c.endArrow === 'arrow' ? '↔' : c.endArrow === 'arrow' ? '→' : c.startArrow === 'arrow' ? '←' : '—';
      L.push(`- [${c.id}] ${sName} ${arrow} ${tName}${c.label ? ` · label ${q(c.label)}` : ''}${c.style.dash !== 'solid' ? ` · ${c.style.dash}` : ''}`);
    }
  }

  const notes = els.filter((e) => e.type === 'sticky' || e.type === 'text');
  if (notes.length) {
    L.push('', `## Text and sticky notes (${notes.length})`);
    for (const n of notes) {
      const near = nearestShape(n, shapes);
      L.push(`- [${n.id}] ${n.type === 'sticky' ? 'sticky' : 'text'} at (${round(n.x)}, ${round(n.y)}): ${q((n.label ?? '').trim())}${near ? ` · next to ${q(nameOf(near))}` : ''}${n.author === 'agent' ? ' · written by agent' : ''}`);
    }
  }

  for (const m of els.filter((e) => e.type === 'markdown')) {
    if (m.type !== 'markdown') continue;
    L.push('', `## Markdown block [${m.id}] at (${round(m.x)}, ${round(m.y)})`, '```markdown', m.content.trim(), '```');
  }
  for (const m of els.filter((e) => e.type === 'mermaid')) {
    if (m.type !== 'mermaid') continue;
    L.push('', `## Mermaid diagram [${m.id}] at (${round(m.x)}, ${round(m.y)})`, '```mermaid', m.source.trim(), '```');
  }

  const strokes = els.filter((e) => e.type === 'path');
  if (strokes.length) {
    L.push('', `## Freehand drawing`);
    L.push(`${strokes.length} pen stroke${strokes.length > 1 ? 's' : ''}. Their meaning is not captured in text: call view_page to see them as an image.`);
    for (const s of strokes.slice(0, 20)) {
      const near = nearestShape(s, shapes);
      L.push(`- [${s.id}] stroke in (${round(s.x)}, ${round(s.y)}) ${round(s.w)}×${round(s.h)}${near ? ` · near ${q(nameOf(near))}` : ''}`);
    }
  }

  const flow = analyzeFlow(page);
  if (flow.paths.length || flow.warnings.length) {
    L.push('', '## Flow analysis');
    if (flow.starts.length) L.push(`Starts: ${flow.starts.map((s) => q(nameOf(s))).join(', ')}`);
    if (flow.ends.length) L.push(`Ends: ${flow.ends.map((s) => q(nameOf(s))).join(', ')}`);
    if (flow.decisions.length) {
      L.push('Decisions:');
      for (const d of flow.decisions) L.push(`- ${q(nameOf(d.el))}: ${d.branches.map((b) => `${b.label || '(unlabeled)'} → ${q(nameOf(b.to))}`).join('; ') || 'no branches'}`);
    }
    if (flow.paths.length) {
      if (conns.some((c) => c.style.dash !== 'solid')) L.push('Dashed arrows are read as dependencies or async calls, not steps, so they are left out of the paths.');
      L.push(`Every path through the flow (${flow.paths.length}${flow.truncated ? '+, list cut short' : ''}). Each one is a case to handle and test:`);
      flow.paths.forEach((p, i) => L.push(`${i + 1}. ${p.join(' → ')}`));
    }
    if (flow.warnings.length) {
      L.push('Gaps to resolve with the user before building:');
      for (const w of flow.warnings) L.push(`- ⚠ ${w}`);
    }
  }
  return L.join('\n');
}

function nearestShape(el: El, shapes: El[]): El | undefined {
  const cx = el.x + el.w / 2, cy = el.y + el.h / 2;
  let best: El | undefined, bestD = 220;
  for (const s of shapes) {
    const dx = Math.max(s.x - cx, 0, cx - (s.x + s.w));
    const dy = Math.max(s.y - cy, 0, cy - (s.y + s.h));
    const d = Math.hypot(dx, dy);
    if (d < bestD) { best = s; bestD = d; }
  }
  return best;
}
