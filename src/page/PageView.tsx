// A document page: a fixed-width sheet with a text column and margins, and one drawing layer on
// top of it. Ink is pinned to the text it sits on and follows it as the text changes. Drawings made
// in empty space get rows of their own, and typing carries on underneath them.
import type { Editor } from '@tiptap/core';
import { FileText, Unlink } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { elBounds, toMap } from '../../shared/geometry';
import { PAPER, type El } from '../../shared/types';
import { Canvas } from '../canvas/Canvas';
import { commit, getState, isGesturing, sendLayout, sendRaw, setInkListener, setOpsTransform, setState, updatePage, upsert, useStore } from '../store';
import { anchorFor, attachToText, measure, resolve, toLayout, zoneOf, type Measured } from './anchors';
import { DocEditor } from './DocEditor';
import { pageHooks } from './hooks';
import { claimRow, clusters, cursorAfter, cursorAt, fitRows, restoreRow, topBlocks, type GoneRow } from './room';

/** Where typing will go after drawing: the line under a drawing, or back where you were writing. */
type Next = { after: string } | 'resume';

export function PageView() {
  const pageId = useStore((s) => s.pageId);
  const page = useStore((s) => s.pages.find((p) => p.id === s.pageId));
  const elements = useStore((s) => s.elements);
  const tool = useStore((s) => s.tool);
  const selecting = useStore((s) => s.selection.length > 0 || !!s.editingId);
  const paperRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const measured = useRef<Measured | null>(null);
  const dirty = useRef(false);
  const moved = useRef(new Set<string>());
  const syncTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [height, setHeight] = useState(1200);

  // Drawing rows and the cursor that follows them.
  const fresh = useRef(new Set<string>());
  const lastInk = useRef(0);
  /** Rows removed because their ink went away, and which row each piece of ink was last in. */
  const goneRows = useRef(new Map<string, GoneRow>());
  const homes = useRef(new Map<string, { bid: string; dy: number }>());
  const roomTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sliding = useRef<Animation[]>([]);
  const next = useRef<Next | null>(null);
  const wasWriting = useRef(false);
  const [ghost, setGhost] = useState<{ x: number; y: number; hint: boolean } | null>(null);

  const placeGhost = useCallback(() => {
    const n = next.current, editor = editorRef.current, paper = paperRef.current;
    if (!n || !editor || !paper) return setGhost(null);
    if (n === 'resume') {
      const c = editor.view.coordsAtPos(editor.state.selection.head), o = paper.getBoundingClientRect();
      return setGhost({ x: c.left - o.left, y: c.top - o.top, hint: false });
    }
    const blocks = topBlocks(editor, paper);
    const i = blocks.findIndex((b) => b.bid === n.after);
    if (i === -1) { next.current = null; return setGhost(null); }
    const line = blocks[i + 1];
    setGhost({ x: PAPER.margin + 2, y: line?.blank ? line.top + 6 : blocks[i].bottom - 24, hint: true });
  }, []);

  const aim = useCallback((n: Next | null) => { next.current = n; placeGhost(); }, [placeGhost]);

  /** Finish any sliding text so positions can be measured. */
  const settle = () => { sliding.current.forEach((a) => a.finish()); sliding.current = []; };

  /** Re-measure the text, move pinned ink to match, and (after local edits) tell the server. */
  const relayout = useCallback((remeasure = true) => {
    const paper = paperRef.current;
    if (!paper) return;
    if (remeasure && sliding.current.some((a) => a.playState === 'running')) return void setTimeout(() => relayout(), 80);
    if (remeasure || !measured.current) measured.current = measure(paper);
    const m = measured.current;
    const els = getState().elements;
    const before = toMap(els);
    let changed = false;
    const now = els.map((el) => {
      const r = resolve(el, m, before);
      if (r !== el) { changed = true; moved.current.add(el.id); }
      return r;
    });
    if (changed) setState({ elements: now });

    // Make the sheet tall enough for the text and every mark on it.
    const body = paper.querySelector('.doc-column')?.getBoundingClientRect();
    const top = paper.getBoundingClientRect().top;
    const map = toMap(now);
    const inkBottom = Math.max(0, ...now.filter((e) => !e.detached).map((e) => { const b = elBounds(e, map); return b.y + b.h; }));
    setHeight(Math.max(window.innerHeight - 52, (body ? body.bottom - top : 0) + 320, inkBottom + 240));
    if (next.current) placeGhost();

    if (dirty.current) {
      clearTimeout(syncTimer.current);
      syncTimer.current = setTimeout(() => {
        const id = getState().pageId;
        if (!id || !measured.current) return;
        sendLayout(id, toLayout(measured.current));
        const changedEls = getState().elements.filter((e) => moved.current.has(e.id));
        if (changedEls.length) sendRaw(upsert(changedEls));
        moved.current.clear();
        dirty.current = false;
      }, 700);
    }
  }, [placeGhost]);

  /** Ink just drawn that isn't on text: in empty space (needs room) or in a drawing that's already there. */
  const waiting = () => {
    const els = getState().elements, m = measured.current;
    if (!m) return [];
    const map = toMap(els);
    return els.filter((e) => fresh.current.has(e.id) && !e.detached).map((el) => ({ el, zone: zoneOf(el, m, map) })).filter((x) => x.zone.in === 'blank' || x.zone.in === 'sketch');
  };

  /** Give waiting drawings their rows, refit rows whose ink changed, and slide the text to its new place. */
  const makeRoom = useCallback((follow = true) => {
    clearTimeout(roomTimer.current);
    const editor = editorRef.current, paper = paperRef.current;
    if (!editor || !paper) return;
    // Never move the page under a pen that's down, or while something is being typed into.
    if (isGesturing() || getState().editingId) { roomTimer.current = setTimeout(() => makeRoom(follow), 300); return; }
    settle();
    measured.current = measure(paper);
    const tops = new Map(topBlocks(editor, paper).map((b) => [b.bid, b.top]));
    const inkY = new Map(getState().elements.map((e) => [e.id, e.y]));
    bringBackRows(editor, paper);
    const drawn = waiting();
    let after = drawn.map((x) => (x.zone.in === 'sketch' ? x.zone.id : null)).filter(Boolean).at(-1) ?? null;
    flushSync(() => {
      for (const group of clusters(drawn.filter((x) => x.zone.in === 'blank').map((x) => x.el), getState().elements)) {
        const ids = new Set(group.map((e) => e.id));
        const live = getState().elements.filter((e) => ids.has(e.id));
        after = claimRow(editor, paper, live, getState().elements);
        // The drawing stays exactly where it was drawn: pin it there, then let everything else move.
        const m = (measured.current = measure(paper));
        const pinned = live.map((e) => { const free = { ...e, anchor: undefined } as El; return { ...free, anchor: anchorFor(free, m, getState().elements) } as El; });
        const byId = new Map(pinned.map((e) => [e.id, e]));
        setState({ elements: getState().elements.map((e) => byId.get(e.id) ?? e) });
        sendRaw(upsert(pinned));
        relayout();
      }
      fresh.current.clear();
      if (measured.current && fitRows(editor, paper, getState().elements, measured.current, goneRows.current)) relayout();
    });
    const rows = new Set(topBlocks(editor, paper).filter((b) => b.auto).map((b) => b.bid));
    for (const e of getState().elements) {
      const bid = e.anchor?.blockId;
      if (bid && rows.has(bid)) homes.current.set(e.id, { bid, dy: e.anchor!.dy });
      else homes.current.delete(e.id);
    }
    slide(editor, paper, tops, inkY);
    if (after && follow) aim({ after });
    else placeGhost();
  }, [aim, placeGhost, relayout]);

  /** Undo or redo brought ink back whose row is gone: put the row back first, and the ink in it. */
  function bringBackRows(editor: Editor, paper: HTMLElement) {
    const home = (e: El) => (e.anchor?.blockId && goneRows.current.has(e.anchor.blockId) ? { bid: e.anchor.blockId, dy: e.anchor.dy } : homes.current.get(e.id));
    const back = getState().elements.flatMap((e) => { const h = fresh.current.has(e.id) ? home(e) : undefined; return h && goneRows.current.has(h.bid) ? [{ e, h }] : []; });
    if (!back.length) return;
    for (const bid of new Set(back.map((x) => x.h.bid))) if (restoreRow(editor, bid, goneRows.current.get(bid)!)) goneRows.current.delete(bid);
    const fixed = new Map(back.filter((x) => !goneRows.current.has(x.h.bid)).map(({ e, h }) => [e.id, { ...e, anchor: { blockId: h.bid, dy: h.dy } } as El]));
    measured.current = measure(paper);
    flushSync(() => setState({ elements: getState().elements.map((e) => fixed.get(e.id) ?? e) }));
    relayout();
    fixed.forEach((_, id) => moved.current.add(id));
  }

  function slide(editor: Editor, paper: HTMLElement, tops: Map<string, number>, inkY: Map<string, number>) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const run = (el: Element | null, dy: number) => {
      if (el && Math.abs(dy) > 1) sliding.current.push(el.animate([{ transform: `translateY(${-dy}px)` }, { transform: 'translateY(0)' }], { duration: 200, easing: 'cubic-bezier(.2,.7,.3,1)' }));
    };
    for (const b of topBlocks(editor, paper).map((x) => ({ ...x, dom: editor.view.nodeDOM(x.pos) as HTMLElement }))) {
      if (tops.has(b.bid)) run(b.dom, b.top - tops.get(b.bid)!);
    }
    for (const e of getState().elements) {
      const dy = e.y - (inkY.get(e.id) ?? e.y);
      // Freehand strokes are drawn inside an svg, so move the svg.
      if (Math.abs(dy) > 1) { const n = paper.querySelector(`.page-ink [data-id="${CSS.escape(e.id)}"]`); run(n?.closest('svg.el') ?? n, dy); }
    }
  }

  // Pin every change to the text under it, and attach strokes drawn over words to those words.
  useEffect(() => {
    setOpsTransform((ops) => {
      const m = measured.current;
      if (!m) return ops;
      dirty.current = true;
      const all = getState().elements;
      return ops.map((o) => (o.op === 'upsert' ? { ...o, element: { ...o.element, anchor: anchorFor(o.element, m, all) } as El } : o));
    });
    pageHooks.attach = (el) => {
      const m = measured.current;
      if (!editorRef.current || !paperRef.current || !m) return el;
      return zoneOf(el, m, toMap(getState().elements)).in === 'text' ? attachToText(el, editorRef.current, paperRef.current) : el;
    };
    pageHooks.tap = (p) => {
      const editor = editorRef.current, paper = paperRef.current;
      if (!editor || !paper) return false;
      // Next to ink, or just after a stroke, a tap is a dot: the i in handwriting, a full stop.
      const els = getState().elements, map = toMap(els);
      const near = els.some((e) => { const b = elBounds(e, map); return p.x > b.x - 40 && p.x < b.x + b.w + 40 && p.y > b.y - 40 && p.y < b.y + b.h + 40; });
      if (near || Date.now() - lastInk.current < 1200 || p.x < PAPER.margin - 24 || p.x > PAPER.margin + PAPER.column + 24) return false;
      aim(null);
      cursorAt(editor, paper, p.x, p.y);
      return true;
    };
    setInkListener((ids) => {
      if (!ids.length) return;
      lastInk.current = Date.now();
      ids.forEach((id) => fresh.current.add(id));
      if (wasWriting.current && !waiting().length) aim('resume');
      clearTimeout(roomTimer.current);
      roomTimer.current = setTimeout(() => makeRoom(), 900);
    });
    return () => { setOpsTransform(null); setInkListener(null); clearTimeout(roomTimer.current); pageHooks.attach = pageHooks.tap = undefined; };
  }, [aim, makeRoom]);

  // Draw, then just type: keys go to the line under the drawing (Esc gives single-key tools back).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      const editor = editorRef.current, st = getState();
      if (!editor || st.selection.length || st.editingId || isGesturing()) return;
      if (!next.current && !waiting().length) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        makeRoom(false);
        wasWriting.current = false;
        aim(null);
        return;
      }
      const compose = e.key === 'Dead' || e.key === 'Process';
      if (e.key.length !== 1 && !compose && !['Enter', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.stopImmediatePropagation();
      if (!compose) e.preventDefault();
      const resuming = next.current === 'resume' && !waiting().length;
      goNext(editor);
      if (resuming && e.key === 'Enter') editor.commands.enter();
      if (e.key.length === 1 && (resuming || e.key !== ' ')) editor.view.dispatch(editor.state.tr.insertText(e.key).scrollIntoView());
    };
    /** Moves the real cursor to where the ghost one is, making room first if a drawing just finished. */
    const goNext = (editor: Editor) => {
      if (waiting().length) makeRoom();
      settle();
      lastInk.current = 0;
      const n = next.current;
      aim(null);
      if (n && n !== 'resume') cursorAfter(editor, n.after); else editor.view.focus();
    };
    const idle = (t: EventTarget | null) => {
      const editor = editorRef.current, st = getState(), el = t as HTMLElement;
      if (!editor || document.activeElement === editor.view.dom || /^(INPUT|TEXTAREA)$/.test(el?.tagName) || st.selection.length || st.editingId || isGesturing()) return null;
      return next.current || waiting().length ? editor : null;
    };
    // Dictation and the emoji picker insert text without pressing keys.
    const onInput = (e: InputEvent) => {
      const editor = idle(e.target);
      if (!editor || !e.data) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      goNext(editor);
      editor.view.dispatch(editor.state.tr.insertText(e.data).scrollIntoView());
    };
    const onPaste = (e: ClipboardEvent) => {
      const editor = idle(e.target);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!editor || !text || text.startsWith('{"agentboard"')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      goNext(editor);
      const html = e.clipboardData!.getData('text/html');
      if (html) editor.view.pasteHTML(html); else editor.view.pasteText(text);
    };
    window.addEventListener('beforeinput', onInput, true);
    window.addEventListener('paste', onPaste, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('beforeinput', onInput, true);
      window.removeEventListener('paste', onPaste, true);
    };
  }, [aim, makeRoom]);

  // Ink changed (yours, another tab's, or the agent's): put anything pinned back on its text.
  useLayoutEffect(() => { relayout(false); }, [elements, relayout]);

  // Text can move without an edit: fonts loading, mermaid rendering, window size.
  useEffect(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const ro = new ResizeObserver(() => relayout());
    const body = paper.querySelector('.doc-column');
    if (body) ro.observe(body);
    document.fonts?.ready.then(() => relayout());
    // First visit: let the server know where blocks are, so agents can see the page.
    dirty.current = true;
    const t = setTimeout(() => relayout(), 300);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [pageId, relayout]);

  const onTextChange = useCallback((local: boolean) => {
    if (local) dirty.current = true;
    requestAnimationFrame(() => relayout());
  }, [relayout]);

  if (!page || !pageId) return null;

  /** Clicking empty paper puts the cursor there; clicking a drawing row goes to the line under it. */
  function onPaperDown(e: React.PointerEvent) {
    const t = e.target as HTMLElement;
    const editor = editorRef.current, paper = paperRef.current;
    if (!t.closest('.page-ink [data-id], .page-ink [data-handle], .page-ink [data-dot], .style-panel, .editor') && getState().selection.length) setState({ selection: [] });
    wasWriting.current = !!editor?.isFocused || next.current === 'resume' || (tool !== 'select' && wasWriting.current);
    if (next.current) aim(null);
    if (tool !== 'select' || e.button !== 0 || !editor || !paper) return;
    settle();
    const o = paper.getBoundingClientRect();
    const x = e.clientX - o.left, y = e.clientY - o.top;
    const row = t.closest<HTMLElement>('.sketch-block.auto');
    const blocks = topBlocks(editor, paper);
    const bare = t === paper || t.matches('.margin-rule, .doc-column, .ProseMirror');
    const below = y > (blocks.at(-1)?.bottom ?? 0);
    if (!row && !(bare && y >= (blocks[0]?.top ?? 0) && (below || !t.matches('.ProseMirror')))) return;
    if (t.closest('.sketch-resize')) return;
    e.preventDefault();
    if (row) cursorAfter(editor, row.dataset.bid!); else cursorAt(editor, paper, x, y);
  }

  return (
    <div className="doc-scroll">
      <Detached />
      <div
        ref={paperRef}
        className={`paper${tool !== 'select' ? ' drawing' : ''}${ghost?.hint ? ' ghosting' : ''}`}
        style={{ width: PAPER.width, height }}
        onPointerDownCapture={onPaperDown}
        onFocusCapture={(e) => { if ((e.target as HTMLElement).classList.contains('ProseMirror') && next.current) aim(null); }}
      >
        <div className="margin-rule left" style={{ left: PAPER.margin - 24 }} />
        <div className="margin-rule right" style={{ left: PAPER.margin + PAPER.column + 24 }} />
        <div className="doc-column" style={{ marginLeft: PAPER.margin, width: PAPER.column, paddingTop: page.file ? 28 : PAPER.top }}>
          {page.file
            ? <FileBar path={page.file.path} missing={!!page.file.missing} />
            : <BigTitle key={pageId} icon={page.icon} title={page.title} onSave={(title) => updatePage(pageId, { title })} />}
          <DocEditor key={pageId} editorRef={editorRef} paperRef={paperRef} onChange={onTextChange} />
        </div>
        {ghost && !selecting && <div className="ghost-cursor" style={{ left: ghost.x, top: ghost.y }}>{ghost.hint && <span>Type to carry on here, or keep drawing</span>}</div>}
        <Canvas mode="page" />
      </div>
    </div>
  );
}

function FileBar({ path, missing }: { path: string; missing: boolean }) {
  const cut = path.lastIndexOf('/');
  return (
    <div className={`file-bar${missing ? ' missing' : ''}`} title={path}>
      <FileText size={14} />
      <span className="file-dir">{path.slice(0, cut + 1).replace(/^\/(Users|home)\/[^/]+/, '~')}</span><b>{path.slice(cut + 1)}</b>
      <span className="file-state">{missing ? 'File not found: edits are not being saved' : 'Text saves to the file, ink beside it'}</span>
    </div>
  );
}

/** Marks whose words were removed from the file: kept here until you put them back or clear them. */
function Detached() {
  const elements = useStore((s) => s.elements);
  const [open, setOpen] = useState(false);
  const lost = elements.filter((e) => e.detached);
  if (!lost.length) return null;
  const name = (e: El) => (e.type === 'path' ? ((e.style.opacity ?? 1) < 1 ? 'Highlight' : 'Pen mark') : e.type === 'sticky' || e.type === 'text' ? 'Note' : e.type === 'connector' ? 'Arrow' : 'Shape');
  const putBack = (e: El) => {
    const paper = document.querySelector('.paper')!.getBoundingClientRect();
    const { detached: _gone, anchor: _old, ...rest } = e;
    // Into the middle of what's on screen, in the right margin, ready to be dragged into place.
    const y = Math.max(80, window.innerHeight / 2 - paper.top), x = PAPER.margin + PAPER.column + 30;
    const back = (rest.type === 'connector'
      ? { ...rest, start: { x, y }, end: { x: x + 90, y } }
      : { ...rest, x, y }) as El;
    commit(upsert([back]));
    setState({ selection: [e.id], tool: 'select' });
  };
  return (
    <div className="detached">
      <button className="detached-head" onClick={() => setOpen(!open)}><Unlink size={14} /> {lost.length} mark{lost.length > 1 ? 's' : ''} lost {lost.length > 1 ? 'their' : 'its'} text <span>{open ? 'Hide' : 'Show'}</span></button>
      {open && lost.map((e) => (
        <div key={e.id} className="detached-item">
          <div><b>{name(e)}</b>{e.label ? ` “${e.label}”` : ''}<small>was on “{e.detached!.text.slice(0, 120)}”</small></div>
          <button onClick={() => putBack(e)}>Put back</button>
          <button onClick={() => commit([{ op: 'delete', id: e.id }])}>Clear</button>
        </div>
      ))}
    </div>
  );
}

function BigTitle({ icon, title, onSave }: { icon: string; title: string; onSave: (t: string) => void }) {
  const [v, setV] = useState(title);
  useEffect(() => setV(title), [title]);
  return (
    <div className="big-title">
      <div className="big-icon">{icon}</div>
      <input
        value={v}
        placeholder="Untitled"
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v.trim() !== title && onSave(v.trim() || 'Untitled')}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); (document.querySelector('.doc-body') as HTMLElement | null)?.focus(); }
        }}
      />
    </div>
  );
}
