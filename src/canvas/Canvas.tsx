// The infinite canvas: pan/zoom, tools, selection, moving, resizing, connecting and editing.
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import {
  boxContains, boxOf, elBounds, findBindTarget, isBindable, resized, routeConnector, sideAnchor, toMap, translated,
  type Box, type Pt, type Side,
} from '../../shared/geometry';
import { PAPER, type ConnectorEl, type El, type PathEl, type ShapeType } from '../../shared/types';
import { cloneElements, measureText, newComponent, newConnector, newMarkdown, newMermaid, newPath, newShape } from '../factory';
import {
  commit, deleteSelection, endGesture, fitCamera, getState, preview, redo, selectTool, setState, toggleLayer, undo, upsert, useStore, type Tool,
} from '../store';
import { Editor, setInitialText } from './Editor';
import { ElementView } from './ElementView';
import { StylePanel } from '../panels/StylePanel';
import { pageHooks } from '../page/hooks';

type Drag =
  | { kind: 'pan'; sx: number; sy: number; cam: { x: number; y: number; z: number } }
  | { kind: 'marquee'; start: Pt; base: string[] }
  | { kind: 'move'; start: Pt; orig: Map<string, El>; moved: boolean; hitId: string }
  | { kind: 'resize'; handle: string; orig: El; keepRatio: boolean }
  | { kind: 'create'; id: string; start: Pt; type: ShapeType }
  | { kind: 'pen'; el: PathEl; at: number }
  | { kind: 'endpoint'; id: string; which: 'start' | 'end'; created: boolean; fromDot?: string }
  | { kind: 'erase'; ids: Set<string> };

const SHORTCUTS: Record<string, Tool> = {
  v: 'select', h: 'hand', p: 'pen', e: 'eraser', r: 'rect', o: 'ellipse', d: 'diamond',
  a: 'arrow', l: 'line', t: 'text', s: 'sticky', f: 'frame', m: 'markdown', g: 'mermaid',
};

// On a page you write with the keyboard, so only drawing tools get letters (and only when not typing).
const PAGE_SHORTCUTS: Record<string, Tool> = {
  v: 'select', p: 'pen', h: 'highlighter', e: 'eraser', r: 'rect', o: 'ellipse', d: 'diamond',
  a: 'arrow', l: 'line', t: 'text', s: 'sticky',
};


const DEFAULT_SIZES: Record<string, [number, number]> = { rect: [170, 80], ellipse: [150, 90], diamond: [170, 110], frame: [520, 340] };
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

const normBox = (a: Pt, b: Pt, square = false): Box => {
  let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  if (square) w = h = Math.max(w, h);
  return { x: b.x < a.x ? a.x - w : a.x, y: b.y < a.y ? a.y - h : a.y, w, h };
};

function resizeBox(o: Box, handle: string, p: Pt, keepRatio: boolean): Box {
  let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
  if (handle.includes('w')) x1 = Math.min(p.x, x2 - 12);
  if (handle.includes('e')) x2 = Math.max(p.x, x1 + 12);
  if (handle.includes('n')) y1 = Math.min(p.y, y2 - 12);
  if (handle.includes('s')) y2 = Math.max(p.y, y1 + 12);
  if (keepRatio && o.w && o.h && handle.length === 2) {
    const ratio = o.w / o.h;
    const w = x2 - x1, h = y2 - y1;
    if (w / h > ratio) { const nh = w / ratio; if (handle.includes('n')) y1 = y2 - nh; else y2 = y1 + nh; }
    else { const nw = h * ratio; if (handle.includes('w')) x1 = x2 - nw; else x2 = x1 + nw; }
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Marks set aside because their text is gone aren't on the page. */
const onPage = (els: El[]) => (els.some((e) => e.detached) ? els.filter((e) => !e.detached) : els);

/** Annotations go above drawings, whatever order they were made in. */
const layered = (els: El[]) => (els.some((e) => e.layer === 'note') ? [...els.filter((e) => e.layer !== 'note'), ...els.filter((e) => e.layer === 'note')] : els);

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
};

/** Ids of everything a move should carry: the selection plus whatever sits inside selected frames. */
function withFrameContents(ids: string[], els: El[]): string[] {
  const out = new Set(ids);
  for (const id of ids) {
    const f = els.find((e) => e.id === id);
    if (f?.type !== 'frame') continue;
    for (const e of els) if (e.id !== id && e.type !== 'connector' && boxContains(boxOf(f), boxOf(e))) out.add(e.id);
  }
  return [...out];
}

/** mode "board": an infinite canvas. mode "page": the drawing layer over a document page. */
export function Canvas({ mode = 'board' }: { mode?: 'board' | 'page' }) {
  const page = mode === 'page';
  const allElements = useStore((s) => s.elements);
  const elements = useMemo(() => layered(onPage(allElements)), [allElements]);
  const camera = useStore((s) => s.camera);
  const tool = useStore((s) => s.tool);
  const selection = useStore((s) => s.selection);
  const editingId = useStore((s) => s.editingId);
  const flash = useStore((s) => s.flash);
  const pageId = useStore((s) => s.pageId);

  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const space = useRef(false);
  const pointer = useRef<Pt>({ x: 0, y: 0 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [bindTarget, setBindTarget] = useState<string | null>(null);
  const [erasing, setErasing] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [panning, setPanning] = useState(false);

  const map = useMemo(() => toMap(elements), [elements]);
  // Fingerprint of which shapes each arrow joins; arrows re-route when it changes.
  const lanes = useMemo(() => elements.filter((e) => e.type === 'connector').map((e) => (e.type === 'connector' ? `${e.id}:${e.start.elementId}-${e.end.elementId}` : '')).join('|'), [elements]);
  const now = Date.now();

  const toWorld = (cx: number, cy: number): Pt => {
    const r = ref.current!.getBoundingClientRect();
    const c = getState().camera;
    return { x: (cx - r.left - c.x) / c.z, y: (cy - r.top - c.y) / c.z };
  };

  const viewportCenter = (): Pt => {
    const r = ref.current!.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };

  // ---- Zoom and scroll ----
  useEffect(() => {
    if (page) return; // the page scrolls normally
    const node = ref.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.editor, .no-canvas') && !e.ctrlKey) return;
      e.preventDefault();
      const c = getState().camera;
      if (e.ctrlKey || e.metaKey) {
        const r = node.getBoundingClientRect();
        const px = e.clientX - r.left, py = e.clientY - r.top;
        const z = Math.min(4, Math.max(0.1, c.z * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0085))));
        setState({ camera: { z, x: px - ((px - c.x) * z) / c.z, y: py - ((py - c.y) * z) / c.z } });
      } else {
        setState({ camera: { ...c, x: c.x - e.deltaX, y: c.y - e.deltaY } });
      }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  // ---- Keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const st = getState();
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === ' ' && !page) { space.current = true; setPanning(true); e.preventDefault(); return; }
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setState({ selection: onPage(st.elements).map((x) => x.id) }); return; }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const copies = cloneElements(st.elements.filter((x) => st.selection.includes(x.id)), 24, 24);
        commit(upsert(copies));
        setState({ selection: copies.map((c) => c.id) });
        return;
      }
      if (mod && (e.key === ']' || e.key === '[')) {
        e.preventDefault();
        commit([{ op: e.key === ']' ? 'front' : 'back', ids: st.selection }]);
        return;
      }
      if (!page && mod && (e.key === '=' || e.key === '+' || e.key === '-')) {
        e.preventDefault();
        zoomBy(e.key === '-' ? 1 / 1.2 : 1.2);
        return;
      }
      if (!page && mod && e.key === '0') { e.preventDefault(); zoomTo(1); return; }
      if (!page && e.shiftKey && e.key === '!') { setState({ camera: fitCamera(st.elements, viewportSize()) }); return; }
      if (mod) return;
      if (e.key === 'Escape') { setState({ selection: [] }); selectTool(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
      if (e.key === 'Enter' && st.selection.length === 1) { e.preventDefault(); startEditing(st.selection[0]); return; }
      if (e.key.startsWith('Arrow') && st.selection.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        commit(upsert(withFrameContents(st.selection, st.elements).map((id) => translated(st.elements.find((x) => x.id === id)!, dx, dy))));
        return;
      }
      // Typing with one shape selected starts writing its label, like Lucidchart.
      if (st.selection.length === 1 && e.key.length === 1 && !e.altKey) {
        const el = st.elements.find((x) => x.id === st.selection[0]);
        if (el && ['rect', 'ellipse', 'diamond', 'sticky', 'text', 'component', 'frame', 'connector'].includes(el.type)) {
          e.preventDefault();
          setInitialText(e.key);
          setState({ editingId: el.id });
          return;
        }
      }
      // Not a letter: right after a drawing, letters are typed under it.
      if (page && e.key === 'Tab' && !e.altKey && (st.tool !== 'select' || st.layer === 'note')) { e.preventDefault(); toggleLayer(); return; }
      const t = (page ? PAGE_SHORTCUTS : SHORTCUTS)[e.key.toLowerCase()];
      if (t === 'select') selectTool();
      else if (t) setState({ tool: t, selection: [] });
    };
    const onUp = (e: KeyboardEvent) => { if (e.key === ' ') { space.current = false; setPanning(false); } };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp); };
  }, []);

  // ---- Clipboard ----
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const st = getState();
      if (!st.selection.length) return;
      const ids = new Set(st.selection);
      const els = st.elements.filter((x) => ids.has(x.id));
      e.clipboardData?.setData('text/plain', JSON.stringify({ agentboard: 1, elements: els }));
      e.preventDefault();
      if (e.type === 'cut') deleteSelection();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      const at = viewportCenter();
      try {
        const data = JSON.parse(text);
        if (data?.agentboard && Array.isArray(data.elements)) {
          e.preventDefault();
          const copies = cloneElements(data.elements, 30, 30);
          commit(upsert(copies));
          setState({ selection: copies.map((c) => c.id) });
          return;
        }
      } catch { /* not ours: paste as text */ }
      if (page) return; // plain text belongs in the document
      e.preventDefault();
      let el: El;
      if (/^\s*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|journey|pie|mindmap|timeline|gitGraph)\b/.test(text)) {
        el = newMermaid(at.x - 230, at.y - 150, text.trim());
      } else if (text.includes('\n') || /^\s*(#|-|\*|>|```|\d+\.)/.test(text)) {
        el = newMarkdown(at.x - 190, at.y - 120, text.trim());
      } else {
        el = newShape('text', at.x, at.y, 0, 0);
        el.label = text.trim();
        el.w = Math.min(640, measureText(el.label, el.style.fontSize) + 12);
        el.h = Math.ceil(el.style.fontSize * 1.45);
      }
      commit(upsert([el]));
      setState({ selection: [el.id], tool: 'select' });
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => { document.removeEventListener('copy', onCopy); document.removeEventListener('cut', onCopy); document.removeEventListener('paste', onPaste); };
  }, []);

  const viewportSize = () => {
    const r = ref.current!.getBoundingClientRect();
    return { w: r.width, h: r.height };
  };

  function zoomTo(z: number) {
    const c = getState().camera;
    const { w, h } = viewportSize();
    z = Math.min(4, Math.max(0.1, z));
    setState({ camera: { z, x: w / 2 - ((w / 2 - c.x) * z) / c.z, y: h / 2 - ((h / 2 - c.y) * z) / c.z } });
  }
  const zoomBy = (f: number) => zoomTo(getState().camera.z * f);

  function startEditing(id: string) {
    const el = getState().elements.find((x) => x.id === id);
    if (!el || el.type === 'path') return;
    setState({ editingId: id, selection: [id] });
  }

  // ---- Pointer ----
  function onPointerDown(e: RPointerEvent<HTMLDivElement>) {
    if (e.button === 2) return;
    const t = e.target as HTMLElement;
    if (t.closest('.editor, .no-canvas')) return;
    const st = getState();
    const p = toWorld(e.clientX, e.clientY);
    // Stop the browser moving focus after we've opened an editor for a new note or label.
    e.preventDefault();
    ref.current!.setPointerCapture(e.pointerId);
    (document.activeElement as HTMLElement | null)?.blur?.();

    if (!page && (e.button === 1 || space.current || st.tool === 'hand')) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, cam: st.camera };
      setPanning(true);
      return;
    }
    setBusy(true);

    const handle = t.closest<HTMLElement>('[data-handle]');
    if (handle) {
      const id = handle.dataset.owner!, h = handle.dataset.handle!;
      const el = map.get(id);
      if (!el) return;
      drag.current = h === 'start' || h === 'end'
        ? { kind: 'endpoint', id, which: h, created: false }
        : { kind: 'resize', handle: h, orig: el, keepRatio: el.type === 'component' || e.shiftKey };
      return;
    }

    const dot = t.closest<HTMLElement>('[data-dot]');
    if (dot) {
      const src = map.get(dot.dataset.owner!);
      if (!src) return;
      const a = sideAnchor(src, dot.dataset.dot as Side);
      const c = newConnector(a.x, a.y, true, src.id);
      c.end = { x: p.x, y: p.y };
      preview(upsert([c]));
      drag.current = { kind: 'endpoint', id: c.id, which: 'end', created: true, fromDot: src.id };
      return;
    }

    const hitId = t.closest('[data-id]')?.getAttribute('data-id') ?? null;

    switch (st.tool) {
      case 'select': {
        if (hitId && map.has(hitId)) {
          let sel = st.selection;
          if (e.shiftKey) sel = sel.includes(hitId) ? sel.filter((x) => x !== hitId) : [...sel, hitId];
          else if (!sel.includes(hitId)) sel = [hitId];
          setState({ selection: sel });
          const moving = withFrameContents(sel, st.elements);
          drag.current = { kind: 'move', start: p, orig: new Map(moving.filter((id) => map.has(id)).map((id) => [id, map.get(id)!] as [string, El])), moved: false, hitId };
        } else {
          drag.current = { kind: 'marquee', start: p, base: e.shiftKey ? st.selection : [] };
          if (!e.shiftKey) setState({ selection: [] });
        }
        break;
      }
      case 'pen': case 'highlighter': {
        const el = newPath(p.x, p.y, st.tool === 'highlighter') as PathEl;
        el.points = [[0, 0, e.pressure || 0.5]];
        drag.current = { kind: 'pen', el, at: Date.now() };
        preview(upsert([el]));
        break;
      }
      case 'eraser': {
        drag.current = { kind: 'erase', ids: new Set() };
        eraseAt(e.clientX, e.clientY);
        break;
      }
      case 'rect': case 'ellipse': case 'diamond': case 'frame': {
        const el = newShape(st.tool, p.x, p.y, 1, 1);
        preview(upsert([el]));
        drag.current = { kind: 'create', id: el.id, start: p, type: st.tool };
        break;
      }
      case 'arrow': case 'line': {
        const target = findBindTarget(onPage(st.elements), p, new Set(), 4 / st.camera.z);
        const c = newConnector(p.x, p.y, st.tool === 'arrow', target?.id);
        preview(upsert([c]));
        drag.current = { kind: 'endpoint', id: c.id, which: 'end', created: true };
        break;
      }
      case 'text': {
        const hit = hitId ? map.get(hitId) : undefined;
        if (hit?.type === 'text') { startEditing(hit.id); break; }
        const el = newShape('text', p.x, p.y - 12, 40, 26);
        commit(upsert([el]));
        setState({ editingId: el.id, selection: [el.id], tool: 'select' });
        break;
      }
      case 'sticky': {
        const [sw, sh] = page ? [164, 124] : [200, 170];
        let sx = p.x - sw / 2;
        if (page) {
          // Notes clicked into a margin stay inside it.
          if (p.x > PAPER.margin + PAPER.column) sx = Math.min(Math.max(sx, PAPER.margin + PAPER.column + 18), PAPER.width - sw - 12);
          else if (p.x < PAPER.margin) sx = Math.max(12, Math.min(sx, PAPER.margin - sw - 18));
        }
        const el = newShape('sticky', sx, p.y - 20, sw, sh);
        commit(upsert([el]));
        setState({ editingId: el.id, selection: [el.id], tool: 'select' });
        break;
      }
      case 'markdown': case 'mermaid': {
        const el = st.tool === 'markdown' ? newMarkdown(p.x, p.y) : newMermaid(p.x, p.y);
        commit(upsert([el]));
        setState({ selection: [el.id], tool: 'select' });
        break;
      }
    }
  }

  function eraseAt(cx: number, cy: number) {
    const d = drag.current;
    if (d?.kind !== 'erase') return;
    const hit = document.elementFromPoint(cx, cy)?.closest('[data-id]')?.getAttribute('data-id');
    // In annotation mode the eraser leaves the page underneath alone.
    if (page && getState().layer === 'note' && hit && map.get(hit)?.layer === 'draw') return;
    if (hit && !d.ids.has(hit)) {
      d.ids.add(hit);
      setErasing(new Set(d.ids));
    }
  }

  function onPointerMove(e: RPointerEvent<HTMLDivElement>) {
    const st = getState();
    const p = toWorld(e.clientX, e.clientY);
    pointer.current = p;
    const d = drag.current;
    const z = st.camera.z;

    if (!d) {
      if (st.tool === 'select' && !st.editingId) {
        const t = findBindTarget(onPage(st.elements), p, new Set(), 20 / z);
        const id = t && t.type !== 'frame' && t.type !== 'text' ? t.id : null;
        if (id !== hoverId) setHoverId(id);
      } else if (hoverId) setHoverId(null);
      return;
    }

    switch (d.kind) {
      case 'pan':
        setState({ camera: { ...d.cam, x: d.cam.x + e.clientX - d.sx, y: d.cam.y + e.clientY - d.sy } });
        break;
      case 'marquee': {
        const box = normBox(d.start, p);
        setMarquee(box);
        const ids = onPage(st.elements).filter((el) => boxContains(box, elBounds(el, map))).map((el) => el.id);
        setState({ selection: [...new Set([...d.base, ...ids])] });
        break;
      }
      case 'move': {
        const dx = p.x - d.start.x, dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) * z < 3) return;
        d.moved = true;
        preview(upsert([...d.orig.values()].map((o) => translated(o, dx, dy))));
        break;
      }
      case 'resize': {
        const box = resizeBox(boxOf(d.orig), d.handle, p, d.keepRatio || e.shiftKey);
        preview(upsert([resized(d.orig, box)]));
        break;
      }
      case 'create': {
        const el = map.get(d.id);
        if (el) preview(upsert([{ ...el, ...normBox(d.start, p, e.shiftKey) }]));
        break;
      }
      case 'pen': {
        const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
        const pts = d.el.points.slice();
        for (const ev of events) {
          const q = toWorld(ev.clientX, ev.clientY);
          pts.push([q.x - d.el.x, q.y - d.el.y, ev.pressure || 0.5]);
        }
        d.el = { ...d.el, points: pts };
        preview(upsert([d.el]));
        break;
      }
      case 'endpoint': {
        const c = map.get(d.id) as ConnectorEl | undefined;
        if (!c) return;
        const other = d.which === 'end' ? c.start : c.end;
        const exclude = new Set([c.id]);
        if (d.fromDot) exclude.add(d.fromDot);
        const target = e.altKey ? undefined : findBindTarget(onPage(st.elements), p, exclude, 6 / z);
        setBindTarget(target?.id ?? null);
        void other;
        preview(upsert([{ ...c, [d.which]: { x: p.x, y: p.y, elementId: target?.id } }]));
        break;
      }
      case 'erase':
        eraseAt(e.clientX, e.clientY);
        break;
    }
  }

  function onPointerUp(e: RPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    setBusy(false);
    if (!space.current) setPanning(false);
    if (!d) return;
    const st = getState();
    const p = toWorld(e.clientX, e.clientY);
    const cur = toMap(st.elements);

    switch (d.kind) {
      case 'marquee':
        setMarquee(null);
        break;
      case 'move':
        if (d.moved) endGesture();
        else if (!e.shiftKey && st.selection.length > 1) setState({ selection: [d.hitId] });
        break;
      case 'resize':
        endGesture();
        break;
      case 'create': {
        const el = cur.get(d.id);
        if (!el) break;
        if (el.w < 8 && el.h < 8) {
          const [w, h] = DEFAULT_SIZES[d.type] ?? [160, 80];
          preview(upsert([{ ...el, x: d.start.x - w / 2, y: d.start.y - h / 2, w, h }]));
        } else if (page && pageHooks.attach) {
          // A box or circle drawn around words pins to them.
          preview(upsert([pageHooks.attach(el)]));
        }
        endGesture();
        setState({ selection: [d.id], tool: 'select' });
        break;
      }
      case 'pen': {
        const pts = d.el.points;
        // A quick tap on a page moves the typing cursor there instead of leaving a dot.
        if (page && Date.now() - d.at < 300 && pts.every((q) => Math.hypot(q[0], q[1]) < 3) && pageHooks.tap) {
          preview([{ op: 'delete', id: d.el.id }]);
          if (pageHooks.tap(p)) { endGesture(); break; }
        }
        if (pts.length < 2) pts.push([pts[0][0] + 0.5, pts[0][1] + 0.5, pts[0][2]]);
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        const minX = Math.min(...xs), minY = Math.min(...ys);
        const el: PathEl = {
          ...d.el,
          x: d.el.x + minX, y: d.el.y + minY,
          w: Math.max(...xs) - minX, h: Math.max(...ys) - minY,
          points: pts.map(([x, y, pr]) => [x - minX, y - minY, pr]),
        };
        preview(upsert([page && pageHooks.attach ? pageHooks.attach(el) : el]));
        endGesture();
        break;
      }
      case 'endpoint': {
        setBindTarget(null);
        const c = cur.get(d.id) as ConnectorEl | undefined;
        if (!c) { endGesture(); break; }
        const r = routeConnector(c, cur);
        const len = Math.hypot(r.end.x - r.start.x, r.end.y - r.start.y);
        if (d.created && len * st.camera.z < 10) {
          preview([{ op: 'delete', id: c.id }]);
          endGesture();
          if (st.tool !== 'select') setState({ tool: 'select' });
          break;
        }
        // Dragging from a shape's dot into empty space makes a new, connected shape.
        const src = d.fromDot ? cur.get(d.fromDot) : undefined;
        if (src && !c.end.elementId && ['rect', 'ellipse', 'diamond', 'component'].includes(src.type)) {
          const copy = cloneElements([src], 0, 0)[0];
          copy.label = '';
          const dirX = p.x - (src.x + src.w / 2), dirY = p.y - (src.y + src.h / 2);
          const horizontal = Math.abs(dirX) > Math.abs(dirY);
          copy.x = horizontal ? (dirX > 0 ? p.x : p.x - src.w) : p.x - src.w / 2;
          copy.y = horizontal ? p.y - src.h / 2 : dirY > 0 ? p.y : p.y - src.h;
          preview(upsert([copy, { ...c, end: { x: p.x, y: p.y, elementId: copy.id } }]));
          endGesture();
          setState({ selection: [copy.id], editingId: copy.type === 'component' ? null : copy.id });
          break;
        }
        endGesture();
        if (d.created) setState({ selection: [c.id], tool: 'select' });
        break;
      }
      case 'erase':
        setErasing(new Set());
        if (d.ids.size) commit([...d.ids].map((id) => ({ op: 'delete', id })));
        break;
    }
  }

  function onDoubleClick(e: React.MouseEvent) {
    // Pointer capture retargets the double-click to the canvas, so look up what is under the pointer.
    const t = (document.elementFromPoint(e.clientX, e.clientY) ?? e.target) as HTMLElement;
    if (t.closest('.editor, .no-canvas')) return;
    const st = getState();
    if (st.tool !== 'select') return;
    const id = t.closest('[data-id]')?.getAttribute('data-id');
    if (id && map.has(id)) return startEditing(id);
    const p = toWorld(e.clientX, e.clientY);
    const el = newShape('text', p.x, p.y - 13, 40, 26);
    commit(upsert([el]));
    setState({ editingId: el.id, selection: [el.id] });
  }

  function onDrop(e: React.DragEvent) {
    const kind = e.dataTransfer.getData('application/x-agentboard-component');
    const shape = e.dataTransfer.getData('application/x-agentboard-shape') as ShapeType | 'markdown' | 'mermaid' | '';
    if (!kind && !shape) return;
    e.preventDefault();
    const p = toWorld(e.clientX, e.clientY);
    let el: El;
    if (kind) el = newComponent(kind, p.x, p.y);
    else if (shape === 'markdown') el = newMarkdown(p.x - 190, p.y - 120);
    else if (shape === 'mermaid') el = newMermaid(p.x - 230, p.y - 150);
    else {
      const [w, h] = shape === 'sticky' ? [200, 170] : DEFAULT_SIZES[shape] ?? [170, 80];
      el = newShape(shape as ShapeType, p.x - w / 2, p.y - h / 2, w, h);
    }
    commit(upsert([el]));
    setState({ selection: [el.id], tool: 'select' });
  }

  // ---- Overlay ----
  const z = camera.z;
  const selected = selection.map((id) => map.get(id)).filter(Boolean) as El[];
  const single = selected.length === 1 ? selected[0] : null;
  const hover = hoverId ? map.get(hoverId) : undefined;
  const showDots = !busy && tool === 'select' && hover && isBindable(hover) && !editingId;
  useEffect(() => { if (tool !== 'select') setHoverId(null); }, [tool]);
  const editing = editingId ? map.get(editingId) : undefined;

  const cursor = panning ? (drag.current?.kind === 'pan' ? 'grabbing' : 'grab')
    : tool === 'hand' ? 'grab'
    : tool === 'pen' || tool === 'highlighter' ? 'crosshair'
    : tool === 'eraser' ? 'cell'
    : tool === 'text' ? 'text'
    : tool === 'select' ? 'default' : 'crosshair';

  const grid = 24 * z;

  return (
    <div
      ref={ref}
      className={`canvas tool-${tool}${page ? ' page-ink' : ''}${page && tool === 'select' ? ' passive' : ''}`}
      style={page ? { cursor: tool === 'select' ? undefined : cursor } : {
        cursor,
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: `${camera.x}px ${camera.y}px`,
        backgroundImage: z > 0.3 ? undefined : 'none',
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => !drag.current && setHoverId(null)}
      onDoubleClick={onDoubleClick}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* No transform on a page, so highlighter strokes can blend with the text under them. */}
      <div className="world" style={page ? undefined : { transform: `translate(${camera.x}px, ${camera.y}px) scale(${z})` }}>
        {elements.map((el) => (
          <div key={el.id} className={erasing.has(el.id) ? 'erasing' : undefined} style={{ display: 'contents' }}>
            <ElementView
              el={el}
              map={map}
              lanes={lanes}
              editing={el.id === editingId}
              flash={(flash[el.id] ?? 0) > now}
              startEl={el.type === 'connector' && el.start.elementId ? map.get(el.start.elementId) : undefined}
              endEl={el.type === 'connector' && el.end.elementId ? map.get(el.end.elementId) : undefined}
            />
          </div>
        ))}

        {/* Selection */}
        {selected.map((el) => {
          if (el.type === 'connector') {
            const r = routeConnector(el, map);
            return (
              <div key={`sel-${el.id}`}>
                <svg className="world-svg overlay-svg" width={1} height={1}>
                  <path d={r.d} fill="none" stroke="#6366f1" strokeWidth={1.5 / z} strokeDasharray={`${4 / z} ${3 / z}`} />
                </svg>
                {single && (['start', 'end'] as const).map((w) => {
                  const pt = w === 'start' ? r.start : r.end;
                  const attached = !!el[w].elementId;
                  return <div key={w} data-handle={w} data-owner={el.id} className={`endpoint${attached ? ' attached' : ''}`} style={{ left: pt.x, top: pt.y, width: 12 / z, height: 12 / z, borderWidth: 2 / z }} />;
                })}
              </div>
            );
          }
          const b = elBounds(el, map);
          const pad = 4 / z;
          return (
            <div key={`sel-${el.id}`} className="sel-box" style={{ left: b.x - pad, top: b.y - pad, width: b.w + pad * 2, height: b.h + pad * 2, borderWidth: 1.5 / z }}>
              {single && el.id === single.id && HANDLES.map((h) => (
                <div key={h} data-handle={h} data-owner={el.id} className={`handle h-${h}`} style={{ width: 10 / z, height: 10 / z, borderWidth: 1.5 / z, margin: -5 / z }} />
              ))}
            </div>
          );
        })}

        {showDots && hover && SIDES.map((side) => {
          const a = sideAnchor(hover, side);
          const off = 18 / z;
          const pos = side === 'left' ? { x: a.x - off, y: a.y } : side === 'right' ? { x: a.x + off, y: a.y } : side === 'top' ? { x: a.x, y: a.y - off } : { x: a.x, y: a.y + off };
          return <div key={side} data-dot={side} data-owner={hover.id} className="dot" style={{ left: pos.x, top: pos.y, width: 14 / z, height: 14 / z, borderWidth: 2 / z }} title="Drag to connect" />;
        })}

        {bindTarget && map.get(bindTarget) && (() => {
          const b = boxOf(map.get(bindTarget)!);
          const pad = 5 / z;
          return <div className="bind-box" style={{ left: b.x - pad, top: b.y - pad, width: b.w + pad * 2, height: b.h + pad * 2, borderWidth: 2.5 / z }} />;
        })()}

        {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, borderWidth: 1 / z }} />}

        {editing && <Editor key={editing.id} el={editing} map={map} />}
      </div>

      {!page && !elements.length && pageId && (
        <div className="empty-hint">
          <div className="empty-title">Start sketching</div>
          <div>Draw with the pen (P), add shapes (R, O, D), connect them with arrows (A),<br />or drop in components from the library. Your agent can draw here too.</div>
        </div>
      )}

      {!busy && single && !editingId && <StylePanel />}
      {!busy && selected.length > 1 && !editingId && <StylePanel />}

      {!page && <ZoomControls zoom={z} onZoom={zoomBy} onFit={() => setState({ camera: fitCamera(getState().elements, viewportSize()) })} onReset={() => zoomTo(1)} />}
    </div>
  );
}

function ZoomControls({ zoom, onZoom, onFit, onReset }: { zoom: number; onZoom: (f: number) => void; onFit: () => void; onReset: () => void }) {
  return (
    <div className="zoom no-canvas">
      <button onClick={() => onZoom(1 / 1.2)} title="Zoom out (⌘−)">−</button>
      <button className="zoom-pct" onClick={onReset} title="Reset to 100% (⌘0)">{Math.round(zoom * 100)}%</button>
      <button onClick={() => onZoom(1.2)} title="Zoom in (⌘+)">+</button>
      <button onClick={onFit} title="Fit to content (⇧1)" className="zoom-fit">Fit</button>
    </div>
  );
}
