// In-place text editing for labels, text, stickies, markdown and mermaid source.
import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { componentKind } from '../../shared/components';
import { routeConnector, type ElMap } from '../../shared/geometry';
import type { El } from '../../shared/types';
import { measureText } from '../factory';
import { commit, getState, setState, upsert } from '../store';

let initialText: string | null = null;
/** Text typed before the editor opened (typing with a shape selected replaces its label). */
export function setInitialText(t: string) { initialText = t; }

function currentText(el: El) {
  if (el.type === 'markdown') return el.content;
  if (el.type === 'mermaid') return el.source;
  return el.label ?? '';
}

export function Editor({ el, map }: { el: El; map: ElMap }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const startValue = useRef(initialText ?? currentText(el));
  initialText = null;

  const isBlock = el.type === 'markdown' || el.type === 'mermaid';
  const multilineEnter = el.type === 'text' || el.type === 'sticky' || isBlock;

  const autosize = () => {
    const t = ref.current;
    if (!t || isBlock || el.type === 'sticky') return;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
    if (el.type === 'text') t.style.width = `${Math.min(640, Math.max(40, measureText(t.value || ' ', el.style.fontSize, el.style.bold) + 16))}px`;
  };

  useLayoutEffect(() => {
    const t = ref.current!;
    t.value = startValue.current;
    t.focus();
    const end = t.value.length;
    t.setSelectionRange(end, end);
    autosize();
  }, []);

  // Commit if the element is closed some other way (switching pages, undo).
  useEffect(() => () => { if (!done.current) finish(); }, []);

  function finish() {
    if (done.current) return;
    done.current = true;
    const value = ref.current?.value ?? startValue.current;
    const latest = getState().elements.find((x) => x.id === el.id);
    setState({ editingId: null });
    if (!latest) return;
    if (latest.type === 'text' && !value.trim()) {
      commit([{ op: 'delete', id: latest.id }]);
      setState({ selection: [] });
      return;
    }
    if (value === currentText(latest)) return;
    let next: El;
    if (latest.type === 'markdown') next = { ...latest, content: value };
    else if (latest.type === 'mermaid') next = { ...latest, source: value };
    else next = { ...latest, label: value };
    if (next.type === 'text') {
      next.w = Math.min(640, Math.max(20, measureText(value, next.style.fontSize, next.style.bold) + 12));
      next.h = Math.max(ref.current?.scrollHeight ?? next.h, next.style.fontSize * 1.45);
    }
    commit(upsert([next]));
  }

  const s = el.style;
  let wrap: CSSProperties;
  let area: CSSProperties = { fontSize: s.fontSize, color: s.textColor, fontWeight: s.bold ? 600 : 400, textAlign: s.align };
  if (el.type === 'connector') {
    const r = routeConnector(el, map);
    wrap = { left: r.mid.x - 90, top: r.mid.y - 16, width: 180, display: 'flex', justifyContent: 'center' };
    area = { ...area, fontSize: 13, textAlign: 'center', background: '#fff', borderRadius: 6, boxShadow: '0 0 0 1.5px #6366f1', width: 180 };
  } else if (el.type === 'component') {
    wrap = { left: el.x - 30, top: el.y + el.h - 20, width: el.w + 60 };
    area = { ...area, fontSize: 13, textAlign: 'center', fontWeight: 500 };
  } else if (el.type === 'frame') {
    wrap = { left: el.x, top: el.y - 30, width: Math.max(el.w, 200) };
    area = { ...area, fontSize: 14, fontWeight: 600, textAlign: 'left', color: s.textColor };
  } else if (el.type === 'text') {
    wrap = { left: el.x, top: el.y };
    area = { ...area, textAlign: s.align };
  } else if (el.type === 'sticky') {
    wrap = { left: el.x, top: el.y, width: el.w, height: el.h };
    area = { ...area, textAlign: 'left', width: '100%', height: '100%', padding: 14, lineHeight: 1.4 };
  } else if (isBlock) {
    wrap = { left: el.x, top: el.y, width: Math.max(el.w, 320), height: Math.max(el.h, 200) };
    area = { width: '100%', height: '100%', fontFamily: 'var(--mono)', fontSize: 13, lineHeight: 1.55, padding: 14, background: '#fff', borderRadius: 10, boxShadow: '0 0 0 2px #6366f1, 0 8px 24px rgba(15,23,42,.12)', textAlign: 'left', color: '#1f2937' };
  } else {
    // Shapes: centred over the shape.
    const inner = el.type === 'diamond' ? 0.62 : 1;
    wrap = { left: el.x + (el.w * (1 - inner)) / 2, top: el.y, width: el.w * inner, height: el.h, display: 'flex', alignItems: 'center' };
    area = { ...area, width: '100%', padding: '0 10px' };
  }

  return (
    <div className="editor" style={{ position: 'absolute', ...wrap }} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        style={area}
        spellCheck={isBlock ? false : undefined}
        placeholder={el.type === 'text' ? 'Type…' : undefined}
        onInput={autosize}
        onBlur={finish}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter') || (e.key === 'Enter' && !e.shiftKey && !multilineEnter)) {
            e.preventDefault();
            ref.current?.blur();
          }
          if (e.key === 'Tab' && isBlock) {
            e.preventDefault();
            const t = ref.current!;
            const { selectionStart: a, selectionEnd: b } = t;
            t.setRangeText('  ', a, b, 'end');
          }
        }}
      />
      {isBlock && <div className="editor-hint">{el.type === 'mermaid' ? 'Mermaid source' : 'Markdown'} · ⌘↵ or Esc to finish</div>}
      {el.type === 'component' && !startValue.current && <div className="editor-hint">{componentKind(el.kind).name}</div>}
    </div>
  );
}
