// App state, undo history and the live connection to the local server.
import { useSyncExternalStore } from 'react';
import { nanoid } from 'nanoid';
import { contentBounds } from '../shared/geometry';
import { applyOps, diffOps } from '../shared/ops';
import type { DocNode, El, Layer, Op, Page, PageKind, PageLayout, PageMeta, ServerMsg, Style } from '../shared/types';

export type Tool =
  | 'select' | 'hand' | 'pen' | 'highlighter' | 'eraser'
  | 'rect' | 'ellipse' | 'diamond' | 'arrow' | 'line'
  | 'text' | 'sticky' | 'frame' | 'markdown' | 'mermaid';

export interface Camera { x: number; y: number; z: number }

export interface AgentState {
  waiting: boolean;
  waitingPageId?: string;
  lastActivity?: number;
  lastMessage?: string;
}

export interface State {
  pages: PageMeta[];
  pageId: string | null;
  kind: PageKind;
  doc: DocNode | null;
  /** Bumped when another client or the agent replaces the document text. */
  docRemote: number;
  elements: El[];
  version: number;
  camera: Camera;
  tool: Tool;
  /** On a page: whether the tools draw on the page itself or annotate on top of it. */
  layer: Layer;
  selection: string[];
  editingId: string | null;
  pen: { color: string; width: number };
  /** The pen in annotation mode: red, so notes stand out from the drawing under them. */
  notePen: { color: string; width: number };
  highlighter: { color: string; width: number };
  connected: boolean;
  agent: AgentState;
  flash: Record<string, number>;
  toast: { id: number; text: string; agent?: boolean } | null;
  libraryOpen: boolean;
  connectOpen: boolean;
  openFileOpen: boolean;
  /** Last style used per kind of element, so new shapes look like the previous one. */
  lastStyle: Partial<Record<'shape' | 'connector' | 'text', Partial<Style>>>;
}

export const clientId = nanoid();

let state: State = {
  pages: [],
  pageId: null,
  kind: 'doc',
  doc: null,
  docRemote: 0,
  elements: [],
  version: 0,
  camera: { x: 0, y: 0, z: 1 },
  tool: 'select',
  layer: 'draw',
  selection: [],
  editingId: null,
  pen: { color: '#1f2937', width: 3 },
  notePen: { color: '#dc2626', width: 3 },
  highlighter: { color: '#facc15', width: 16 },
  connected: false,
  agent: { waiting: false },
  flash: {},
  toast: null,
  libraryOpen: false,
  connectOpen: false,
  openFileOpen: false,
  lastStyle: {},
};

const listeners = new Set<() => void>();

export const getState = () => state;

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if ('camera' in p && state.pageId) saveCamera(state.pageId, state.camera);
  listeners.forEach((l) => l());
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => selector(state),
  );
}

// ---- Connection ------------------------------------------------------------------

let ws: WebSocket | null = null;
let outbox: string[] = [];

export function connect() {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => {
    setState({ connected: true });
    for (const m of outbox) ws!.send(m);
    outbox = [];
    // Reload the open page in case we missed changes while disconnected.
    if (state.pageId) openPage(state.pageId, { keepCamera: true });
  };
  ws.onclose = () => {
    setState({ connected: false });
    setTimeout(connect, 1000);
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data) as ServerMsg);
}

function send(pageId: string, ops: Op[]) {
  const msg = JSON.stringify({ type: 'ops', pageId, ops, clientId });
  if (ws?.readyState === WebSocket.OPEN) ws.send(msg);
  else outbox.push(msg);
}

/** Revision of the last text we received; the server merges our edits if it has moved on since. */
let seenRev = 0;
let unsent: { pageId: string; doc: DocNode; timer: ReturnType<typeof setTimeout> } | null = null;

/** Sends the page's text shortly after the last keystroke. */
export function queueDoc(pageId: string, doc: DocNode) {
  if (unsent) clearTimeout(unsent.timer);
  unsent = { pageId, doc, timer: setTimeout(flushDoc, 250) };
}

export function flushDoc() {
  if (!unsent) return;
  clearTimeout(unsent.timer);
  const msg = JSON.stringify({ type: 'doc', pageId: unsent.pageId, doc: unsent.doc, seen: seenRev, clientId });
  unsent = null;
  if (ws?.readyState === WebSocket.OPEN) ws.send(msg);
  else outbox.push(msg);
}

export function sendLayout(pageId: string, layout: PageLayout) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'layout', pageId, layout, clientId }));
}

/** Sync without recording undo, e.g. positions that moved because the text above them changed. */
export function sendRaw(ops: Op[]) {
  if (state.pageId && ops.length) send(state.pageId, ops);
}

function handle(msg: ServerMsg) {
  switch (msg.type) {
    case 'pages': {
      setState({ pages: msg.pages });
      if (!state.pageId || !msg.pages.some((p) => p.id === state.pageId)) {
        const fromUrl = new URLSearchParams(location.search).get('page');
        const target = msg.pages.find((p) => p.id === fromUrl) ?? msg.pages[0];
        if (target) openPage(target.id);
      }
      break;
    }
    case 'page-deleted':
      if (msg.pageId === state.pageId) setState({ pageId: null });
      break;
    case 'ops':
      if (msg.pageId === state.pageId && msg.clientId !== clientId) {
        setState({ elements: applyOps(state.elements, msg.ops), version: msg.version });
      }
      break;
    case 'doc':
      if (msg.pageId !== state.pageId || msg.clientId === clientId) break;
      // Typing hasn't been sent yet: send it against the text it was typed into, and the server
      // answers with both sets of changes merged.
      if (unsent) { flushDoc(); break; }
      seenRev = msg.rev;
      setState({ doc: msg.doc, docRemote: state.docRemote + 1 });
      break;
    case 'notice':
      if (msg.pageId === state.pageId) toast(msg.text);
      break;
    case 'agent-status':
      setState({ agent: { waiting: msg.waiting, waitingPageId: msg.waitingPageId, lastActivity: msg.lastActivity, lastMessage: msg.lastMessage } });
      break;
    case 'agent-activity': {
      if (msg.pageId === state.pageId && msg.ids.length) {
        const until = Date.now() + 2600;
        setState({ flash: { ...state.flash, ...Object.fromEntries(msg.ids.map((id) => [id, until])) } });
        setTimeout(() => setState({ flash: Object.fromEntries(Object.entries(state.flash).filter(([, t]) => t > Date.now())) }), 2700);
      }
      if (msg.message) toast(msg.message, true);
      break;
    }
  }
}

export function toast(text: string, agent = false) {
  const id = Date.now();
  setState({ toast: { id, text, agent } });
  setTimeout(() => { if (state.toast?.id === id) setState({ toast: null }); }, 3500);
}

// ---- Pages -----------------------------------------------------------------------

const cameraKey = (id: string) => `agentboard:camera:${id}`;
function saveCamera(id: string, c: Camera) {
  try { localStorage.setItem(cameraKey(id), JSON.stringify(c)); } catch { /* storage full or blocked */ }
}

export async function openPage(id: string, opts: { keepCamera?: boolean } = {}) {
  flushDoc();
  const res = await fetch(`/api/pages/${id}`);
  if (!res.ok) return;
  const page = (await res.json()) as Page;
  const switching = state.pageId !== id;
  let camera = state.camera;
  if (switching && !opts.keepCamera) {
    const saved = localStorage.getItem(cameraKey(id));
    camera = saved ? JSON.parse(saved) : fitCamera(page.elements);
  }
  if (switching) {
    history.undo = [];
    history.redo = [];
    const url = new URL(location.href);
    url.searchParams.set('page', id);
    window.history.replaceState(null, '', url);
  }
  const kind: PageKind = page.kind ?? 'board';
  seenRev = page.docRev ?? 0;
  setState({
    pageId: id, kind, doc: page.doc ?? null, docRemote: state.docRemote + 1,
    elements: page.elements, version: page.version, camera: kind === 'doc' ? { x: 0, y: 0, z: 1 } : camera,
    selection: switching ? [] : state.selection, editingId: null,
    tool: switching ? 'select' : state.tool, layer: switching ? 'draw' : state.layer,
  });
}

export function fitCamera(els: El[], viewport = { w: window.innerWidth - 260, h: window.innerHeight - 52 }): Camera {
  const b = contentBounds(els);
  if (!b) return { x: viewport.w / 2, y: viewport.h / 3, z: 1 };
  const z = Math.min(1.25, Math.max(0.2, Math.min((viewport.w - 160) / Math.max(b.w, 1), (viewport.h - 160) / Math.max(b.h, 1))));
  return { x: viewport.w / 2 - (b.x + b.w / 2) * z, y: viewport.h / 2 - (b.y + b.h / 2) * z, z };
}

export async function createPage(kind: PageKind = 'doc', title = 'Untitled', icon = kind === 'doc' ? '📄' : '🧩') {
  const res = await fetch('/api/pages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, icon, kind }) });
  const page = (await res.json()) as Page;
  setState({ pages: [...state.pages.filter((p) => p.id !== page.id), page] });
  await openPage(page.id);
  return page;
}

export async function openFile(path: string): Promise<string | null> {
  const res = await fetch('/api/files/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  const r = await res.json();
  if (!res.ok) return r.error ?? 'Could not open that file.';
  await openPage(r.id);
  return null;
}

export async function updatePage(id: string, patch: Partial<Pick<PageMeta, 'title' | 'icon' | 'order'>>) {
  setState({ pages: state.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  await fetch(`/api/pages/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
}

export async function deletePage(id: string) {
  await fetch(`/api/pages/${id}`, { method: 'DELETE' });
}

// ---- Editing and undo ------------------------------------------------------------

interface Entry { pageId: string; undo: Op[]; redo: Op[] }
const history: { undo: Entry[]; redo: Entry[] } = { undo: [], redo: [] };

function push(before: El[], after: El[]) {
  if (!state.pageId || before === after) return;
  const undoOps = diffOps(after, before);
  if (!undoOps.length) return;
  history.undo.push({ pageId: state.pageId, undo: undoOps, redo: diffOps(before, after) });
  if (history.undo.length > 200) history.undo.shift();
  history.redo = [];
}

let transform: ((ops: Op[]) => Op[]) | null = null;
/** Document pages re-pin every changed element to the text under it before it is applied. */
export function setOpsTransform(fn: ((ops: Op[]) => Op[]) | null) { transform = fn; }

let onInk: ((ids: string[], replayed: boolean) => void) | null = null;
/** Document pages make room for drawings: told about every finished local change, including undo. */
export function setInkListener(fn: ((ids: string[], replayed: boolean) => void) | null) { onInk = fn; }
const touched = (ops: Op[]) => ops.flatMap((o) => (o.op === 'upsert' ? [o.element.id] : o.op === 'delete' ? [o.id] : []));

export const isGesturing = () => gestureStart !== null;

/** Apply a change, send it to the server and record it for undo. */
export function commit(ops: Op[]) {
  if (!state.pageId || !ops.length) return;
  if (transform) ops = transform(ops);
  const before = state.elements;
  const after = applyOps(before, ops);
  setState({ elements: after });
  send(state.pageId, ops);
  push(before, after);
  onInk?.(touched(ops), false);
}

let gestureStart: El[] | null = null;

/** Live changes during a drag: synced right away, recorded as one undo step at the end. */
export function preview(ops: Op[]) {
  if (!state.pageId || !ops.length) return;
  if (transform) ops = transform(ops);
  if (!gestureStart) gestureStart = state.elements;
  setState({ elements: applyOps(state.elements, ops) });
  send(state.pageId, ops);
}

export function endGesture() {
  const start = gestureStart;
  gestureStart = null;
  if (!start) return;
  push(start, state.elements);
  onInk?.(touched(diffOps(start, state.elements)), false);
}

function replay(from: Entry[], to: Entry[], pick: (e: Entry) => Op[]) {
  const entry = from.pop();
  if (!entry || entry.pageId !== state.pageId) return;
  setState({ elements: applyOps(state.elements, pick(entry)), editingId: null });
  send(entry.pageId, pick(entry));
  to.push(entry);
  onInk?.(touched(pick(entry)), true);
  const alive = new Set(state.elements.map((e) => e.id));
  setState({ selection: state.selection.filter((id) => alive.has(id)) });
}

export const undo = () => replay(history.undo, history.redo, (e) => e.undo);
export const redo = () => replay(history.redo, history.undo, (e) => e.redo);

/** Going back to writing: the pen draws again next time it is picked up. */
export const selectTool = () => setState({ tool: 'select', layer: 'draw', libraryOpen: false });

/** Switches between drawing on the page and annotating on top of it, picking up the pen if nothing is. */
export const toggleLayer = (layer: Layer = state.layer === 'note' ? 'draw' : 'note') => setState({ layer, selection: [], tool: state.tool === 'select' ? 'pen' : state.tool });

export const upsert = (els: El[]): Op[] => els.map((element) => ({ op: 'upsert', element: { ...element, updatedAt: Date.now() } }));

export function deleteSelection() {
  const ids = state.selection;
  if (!ids.length) return;
  commit(ids.map((id) => ({ op: 'delete', id })));
  setState({ selection: [] });
}

export async function handoff(note: string) {
  if (!state.pageId) return;
  const res = await fetch('/api/handoff', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pageId: state.pageId, note }) });
  const r = await res.json();
  toast(r.delivered ? 'Sent to your agent' : 'Saved for your agent: it will get this the next time it checks the board');
}
