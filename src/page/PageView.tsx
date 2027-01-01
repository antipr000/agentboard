// A document page: a fixed-width sheet with a text column and margins that you write and draw on.
// Drawing mode: a drawing owns the lines it's on. Text moves out from under it, and typing carries on
// below. Annotation mode: marks go on a layer above, pinned to what they're on, and move nothing.
import type { Editor } from '@tiptap/core';
import { FileText, Unlink } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { elBounds, pinPoint, toMap, translated } from '../../shared/geometry';
import { PAPER, type El } from '../../shared/types';
import { Canvas } from '../canvas/Canvas';
import { commit, getState, isGesturing, selectTool, sendLayout, sendRaw, setInkListener, setOpsTransform, setState, updatePage, upsert, useStore } from '../store';
import { anchorFor, attachToText, measure, resolve, toLayout, zoneOf, type Measured } from './anchors';
import { DocEditor } from './DocEditor';
import { pageHooks } from './hooks';
import {
  addRow, clusters, cursorAfter, cursorAt, fitRows, inMargin, isDrawing, restoreRow, rowFor, rowOf, sketchIds, SPARE, spotFor, topBlocks, union,
  type GoneRow,
} from './room';

/** Where typing will go after drawing: the line under a drawing, or back where you were writing. */
type Next = { after: string } | 'resume';

export function PageView() {
  const pageId = useStore((s) => s.pageId);
  const page = useStore((s) => s.pages.find((p) => p.id === s.pageId));
  const elements = useStore((s) => s.elements);
  const tool = useStore((s) => s.tool);
  const layer = useStore((s) => s.layer);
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
  /** Of those, the ones undo or redo brought back. */
  const replayed = useRef(new Set<string>());
  /** The drawing being worked on: it keeps spare room under it until you write or click elsewhere. */
  const active = useRef<string | null>(null);
  const arranging = useRef(false);
  /** The pen is down or was a moment ago, so don't offer a cursor yet. */
  const inking = useRef(false);
  const lastInk = useRef(0);
  /** Rows removed because their ink went away, and which row each piece of ink was last in. */
  const goneRows = useRef(new Map<string, GoneRow>());
  const homes = useRef(new Map<string, { bid: string; dy: number }>());
  const roomTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const ghostTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tidyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sliding = useRef<Animation[]>([]);
  const next = useRef<Next | null>(null);
  const wasWriting = useRef(false);
  const [ghost, setGhost] = useState<{ x: number; y: number; hint: boolean } | null>(null);

  const placeGhost = useCallback(() => {
    const n = next.current, editor = editorRef.current, paper = paperRef.current;
    if (!n || !editor || !paper || inking.current) return setGhost(null);
    if (n === 'resume') {
      const c = editor.view.coordsAtPos(editor.state.selection.head), o = paper.getBoundingClientRect();
      return setGhost({ x: c.left - o.left, y: c.top - o.top, hint: false });
    }
    const blocks = topBlocks(editor, paper);
    const i = blocks.findIndex((b) => b.bid === n.after);
    if (i === -1) { next.current = null; return setGhost(null); }
    // Right under the drawing, where the line will be once the spare room closes.
    const bottom = blocks[i].bottom - (blocks[i].auto && n.after === active.current ? SPARE : 0);
    setGhost({ x: PAPER.margin + 2, y: bottom + 6, hint: true });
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

  /** Ink just drawn on the page itself that hasn't been given its place yet. */
  const waiting = () => {
    const editor = editorRef.current;
    if (!editor || !fresh.current.size) return [];
    const els = getState().elements, map = toMap(els), rows = sketchIds(editor);
    return els.filter((e) => fresh.current.has(e.id) && !e.detached && isDrawing(e, rows, map));
  };

  /**
   * Gives new drawings their own lines, refits the rows of changed ones, and slides the text to its
   * new place. `quick` runs as soon as the pen lifts and only moves text; anything that would move
   * the ink itself waits for a pause, so strokes still being added line up.
   */
  const makeRoom = useCallback(({ quick = false, follow = true, still = false } = {}) => {
    const editor = editorRef.current, paper = paperRef.current;
    if (!editor || !paper) return;
    if (!quick) clearTimeout(roomTimer.current);
    // Never move the page under a pen that's down, or while something is being typed into.
    if (isGesturing() || getState().editingId) {
      if (!quick) roomTimer.current = setTimeout(() => makeRoom({ follow }), 300);
      return;
    }
    settle();
    arranging.current = true;
    const tops = new Map(topBlocks(editor, paper).map((b) => [b.bid, b.top]));
    const inkY = new Map(getState().elements.map((e) => [e.id, e.y]));
    let placed: string | null = null;
    flushSync(() => {
      relayout();
      bringBack(editor);
      const later = new Set<string>();
      const put = (group: El[]) => {
        const map = toMap(getState().elements);
        const box = union(group.map((e) => elBounds(e, map)));
        const blocks = topBlocks(editor, paper);
        const joined = group.map((e) => (e.type === 'connector' ? rowOf(e, map) : undefined)).find(Boolean);
        const home = group.map((e) => homes.current.get(e.id)?.bid).find(Boolean);
        const rows = blocks.filter((b) => b.type === 'sketch');
        const row = rows.find((b) => b.bid === joined) ?? rowFor(box, rows, home ?? active.current);
        if (!row && inMargin(box)) return;
        const moves = row ? row.top - box.y > 6 : spotFor(blocks, box).shift > 0;
        if (quick && moves) return group.forEach((e) => later.add(e.id));
        const bid = row?.bid ?? addRow(editor, paper, box);
        pinTo(bid, group, editor, paper);
        relayout();
        // Moving something already on the page isn't a cue to start writing.
        if (group.some((e) => !homes.current.has(e.id))) placed = bid;
      };
      const map = toMap(getState().elements);
      const drawn = waiting();
      const attached = (e: El) => e.type === 'connector' && (!!e.start.elementId || !!e.end.elementId);
      for (const group of clusters(drawn.filter((e) => !attached(e)), map)) put(group);
      // Arrows go wherever the shapes they're attached to went.
      for (const e of drawn.filter(attached)) if (rowOf(e, toMap(getState().elements))) put([e]);
      fresh.current = later;
      if (placed && follow) active.current = placed;
      if (fitRows(editor, paper, getState().elements, active.current, goneRows.current)) relayout();
    });
    arranging.current = false;
    const map = toMap(getState().elements), rows = sketchIds(editor);
    for (const e of getState().elements) {
      const bid = e.anchor?.blockId;
      if (bid && rows.has(bid) && isDrawing(e, rows, map)) homes.current.set(e.id, { bid, dy: e.anchor!.dy });
      else homes.current.delete(e.id);
    }
    if (!still) slide(editor, paper, tops, inkY);
    if (placed && follow) next.current = { after: placed };
    else if (!quick && follow && !next.current && wasWriting.current) next.current = 'resume';
    placeGhost();
  }, [placeGhost, relayout]);

  /** Makes marks part of the drawing in a row, moving the whole drawing down if they stick out above it. */
  function pinTo(bid: string, group: El[], editor: Editor, paper: HTMLElement) {
    const row = topBlocks(editor, paper).find((b) => b.bid === bid)!;
    const els = getState().elements, map = toMap(els), ids = new Set(group.map((e) => e.id));
    const top = union(group.map((e) => elBounds(e, map))).y;
    const dy = row.top - top > 6 ? row.top + 4 - top : 0;
    const changed: El[] = [];
    const after = els.map((e) => {
      const mine = ids.has(e.id);
      if (!mine && !(dy && e.anchor?.blockId === bid)) return e;
      const el = translated(e, 0, dy);
      const held = el.type === 'connector' && el.start.elementId && el.end.elementId;
      const out = { ...el, anchor: held ? undefined : mine ? { blockId: bid, dy: pinPoint(el, map).y - row.top } : { ...e.anchor!, dy: e.anchor!.dy + dy } } as El;
      changed.push(out);
      return out;
    });
    setState({ elements: after });
    sendRaw(upsert(changed));
  }

  /** Undo or redo brought ink back: return it to its drawing, putting the row back first if it's gone. */
  function bringBack(editor: Editor) {
    const ids = replayed.current;
    replayed.current = new Set();
    if (!ids.size) return;
    const rows = sketchIds(editor);
    const known = (bid?: string) => !!bid && (rows.has(bid) || goneRows.current.has(bid));
    const fixed = new Map<string, El>();
    for (const e of getState().elements) {
      if (!ids.has(e.id) || e.layer === 'note') continue;
      const home = known(e.anchor?.blockId) ? { bid: e.anchor!.blockId!, dy: e.anchor!.dy } : homes.current.get(e.id);
      if (!home || !known(home.bid)) continue;
      if (!rows.has(home.bid)) {
        if (!restoreRow(editor, home.bid, goneRows.current.get(home.bid)!)) continue;
        goneRows.current.delete(home.bid);
        rows.add(home.bid);
      }
      fixed.set(e.id, { ...e, anchor: { blockId: home.bid, dy: home.dy } } as El);
      fresh.current.delete(e.id);
      moved.current.add(e.id);
    }
    if (!fixed.size) return;
    dirty.current = true;
    setState({ elements: getState().elements.map((e) => fixed.get(e.id) ?? e) });
    relayout();
  }

  /** Done with a drawing for now: close the spare room under it. */
  const tighten = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    makeRoom({ follow: false });
  }, [makeRoom]);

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
      return el.layer === 'note' && zoneOf(el, m, toMap(getState().elements)).in === 'text' ? attachToText(el, editorRef.current, paperRef.current) : el;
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
      setTimeout(tighten, 0);
      return true;
    };
    setInkListener((ids, again) => {
      const editor = editorRef.current;
      if (!ids.length || !editor) return;
      lastInk.current = Date.now();
      const map = toMap(getState().elements), rows = sketchIds(editor);
      const drew = ids.filter((id) => { const e = map.get(id); return !e || isDrawing(e, rows, map); });
      if (!drew.length) {
        // An annotation: nothing moves, and writing picks up where it was.
        if (!next.current && wasWriting.current) next.current = 'resume';
        return placeGhost();
      }
      for (const id of drew) { fresh.current.add(id); if (again) replayed.current.add(id); }
      // After the event that finished the stroke, so the canvas has let go of it.
      setTimeout(() => makeRoom({ quick: true }), 0);
      clearTimeout(roomTimer.current);
      roomTimer.current = setTimeout(() => makeRoom(), 900);
    });
    return () => { setOpsTransform(null); setInkListener(null); [roomTimer, ghostTimer, tidyTimer].forEach((t) => clearTimeout(t.current)); pageHooks.attach = pageHooks.tap = undefined; };
  }, [aim, makeRoom, placeGhost, tighten]);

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
        active.current = null;
        makeRoom({ follow: false });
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
      inking.current = false;
      if (waiting().length) makeRoom();
      tighten();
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
    const t = setTimeout(() => { relayout(); makeRoom({ follow: false, still: true }); }, 300);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [pageId, relayout, makeRoom]);

  const onTextChange = useCallback((local: boolean) => {
    if (local) dirty.current = true;
    requestAnimationFrame(() => relayout());
    if (!local || arranging.current) return;
    // Editing the text can remove a drawing's row, or copy one without its ink.
    clearTimeout(tidyTimer.current);
    tidyTimer.current = setTimeout(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const els = getState().elements.filter((e) => !e.detached), map = toMap(els), rows = sketchIds(editor);
      const drawn = els.filter((e) => isDrawing(e, rows, map));
      const used = new Set(drawn.map((e) => rowOf(e, map)));
      const lost = drawn.filter((e) => e.anchor && !rows.has(rowOf(e, map) ?? '') && !inMargin(elBounds(e, map)));
      let empty = false;
      editor.state.doc.forEach((n) => { if (n.type.name === 'sketch' && n.attrs.auto && !used.has(n.attrs.bid)) empty = true; });
      lost.forEach((e) => fresh.current.add(e.id));
      if (lost.length || empty) makeRoom({ follow: false });
    }, 300);
  }, [relayout, makeRoom]);

  if (!page || !pageId) return null;

  /** Clicking empty paper puts the cursor there; clicking a drawing row goes to the line under it. */
  function onPaperDown(e: React.PointerEvent) {
    const t = e.target as HTMLElement;
    const editor = editorRef.current, paper = paperRef.current;
    const picked = getState().selection.length > 0;
    if (picked && !t.closest('.page-ink [data-id], .page-ink [data-handle], .page-ink [data-dot], .style-panel, .editor')) setState({ selection: [] });
    wasWriting.current = !!editor?.isFocused || next.current === 'resume' || (tool !== 'select' && wasWriting.current);
    clearTimeout(ghostTimer.current);
    if (t.closest('.style-panel, .editor')) return;
    inking.current = tool !== 'select';
    if (inking.current) setGhost(null); else aim(null);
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
    // Clicking away from a selected shape only lets go of it.
    if (row && picked) return;
    if (row) cursorAfter(editor, row.dataset.bid!); else cursorAt(editor, paper, x, y);
  }

  function onPaperUp() {
    if (tool === 'select') { if (editorRef.current?.isFocused) setTimeout(tighten, 0); return; }
    clearTimeout(ghostTimer.current);
    ghostTimer.current = setTimeout(() => { inking.current = false; placeGhost(); }, 950);
  }

  return (
    <div className="doc-scroll">
      <Detached />
      <div
        ref={paperRef}
        className={`paper${tool !== 'select' ? ` drawing on-${layer}` : ''}${ghost?.hint ? ' ghosting' : ''}`}
        style={{ width: PAPER.width, height }}
        onPointerDownCapture={onPaperDown}
        onPointerUpCapture={onPaperUp}
        onFocusCapture={(e) => {
          if (!(e.target as HTMLElement).classList.contains('ProseMirror')) return;
          if (next.current) aim(null);
          if (getState().tool === 'select' && getState().layer !== 'draw') selectTool();
        }}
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
