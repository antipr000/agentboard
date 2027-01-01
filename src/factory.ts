// Creating new elements in the browser with sensible defaults.
import { nanoid } from 'nanoid';
import { STICKY_COLORS } from '../shared/components';
import { DEFAULT_STYLE, type ConnectorEl, type El, type Layer, type ShapeType, type Style } from '../shared/types';
import { getState } from './store';

export const MARKDOWN_TEMPLATE = `## Notes

- Write **markdown** here
- Double-click to edit
`;

export const MERMAID_TEMPLATE = `flowchart LR
  A[Request] --> B{Valid?}
  B -- yes --> C[Process]
  B -- no --> D[Reject]
`;

/** Which layer of a page a new mark goes on. Highlights and margin notes are always annotations. */
function layerFor(annotates = false): { layer?: Layer } {
  const s = getState();
  return s.kind === 'doc' ? { layer: annotates ? 'note' : s.layer } : {};
}
const annotating = () => getState().kind === 'doc' && getState().layer === 'note';

const base = (style: Partial<Style> = {}, annotates = false) => ({
  ...layerFor(annotates),
  id: nanoid(8),
  author: 'user' as const,
  updatedAt: Date.now(),
  style: { ...DEFAULT_STYLE, ...style },
});

export function newShape(type: ShapeType, x: number, y: number, w: number, h: number): El {
  const last = getState().lastStyle;
  const style: Partial<Style> =
    type === 'text' ? { fill: 'none', align: 'left', fontSize: 18, ...last.text }
    : type === 'sticky' ? { fill: STICKY_COLORS[0], stroke: 'none', align: 'left', fontSize: 16 }
    : type === 'frame' ? { fill: '#f8fafc', stroke: '#94a3b8', strokeWidth: 1.5 }
    : { ...last.shape };
  // An annotation mustn't hide what it is about.
  if (annotating() && type !== 'sticky') Object.assign(style, type === 'text' ? { textColor: getState().notePen.color } : { fill: 'none', stroke: getState().notePen.color, textColor: getState().notePen.color });
  return { ...base(style, type === 'sticky'), type, x, y, w, h, label: '' } as El;
}

export function newConnector(x: number, y: number, arrow: boolean, startId?: string): ConnectorEl {
  const last = getState().lastStyle.connector ?? {};
  return {
    ...base({ stroke: '#475569', ...last, ...(annotating() ? { stroke: getState().notePen.color } : {}) }),
    type: 'connector',
    x: 0, y: 0, w: 0, h: 0,
    start: { x, y, elementId: startId },
    end: { x, y },
    routing: arrow ? 'elbow' : 'straight',
    startArrow: 'none',
    endArrow: arrow ? 'arrow' : 'none',
  };
}

export function newComponent(kind: string, cx: number, cy: number): El {
  return { ...base(), type: 'component', kind, x: cx - 52, y: cy - 49, w: 104, h: 98, label: '' };
}

export function newMarkdown(x: number, y: number, content = MARKDOWN_TEMPLATE): El {
  return { ...base(), type: 'markdown', x, y, w: 380, h: 240, content };
}

export function newMermaid(x: number, y: number, source = MERMAID_TEMPLATE): El {
  return { ...base(), type: 'mermaid', x, y, w: 460, h: 300, source };
}

export function newPath(x: number, y: number, highlighter = false): El {
  const { highlighter: hl } = getState();
  const pen = annotating() ? getState().notePen : getState().pen;
  const style = highlighter ? { stroke: hl.color, strokeWidth: hl.width, opacity: 0.38 } : { stroke: pen.color, strokeWidth: pen.width };
  return { ...base(style, highlighter), type: 'path', x, y, w: 0, h: 0, points: [] };
}

/** Width a text element needs for its longest line. */
export function measureText(text: string, fontSize: number, bold = false): number {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `${bold ? 600 : 400} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif`;
  return Math.max(...text.split('\n').map((l) => ctx.measureText(l).width), 0);
}

/** Copies elements with fresh ids, keeping connectors between copied shapes attached. */
export function cloneElements(els: El[], dx: number, dy: number): El[] {
  const ids = new Map(els.map((e) => [e.id, nanoid(8)]));
  return els.map((e) => {
    const copy: El = { ...layerFor(), ...structuredClone(e), id: ids.get(e.id)!, author: 'user', updatedAt: Date.now() };
    if (copy.type === 'connector') {
      for (const which of ['start', 'end'] as const) {
        const ep = copy[which];
        if (ep.elementId && ids.has(ep.elementId)) copy[which] = { ...ep, elementId: ids.get(ep.elementId) };
        else copy[which] = { x: ep.x + dx, y: ep.y + dy };
      }
      return copy;
    }
    return { ...copy, x: copy.x + dx, y: copy.y + dy };
  });
}
