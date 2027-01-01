import {
  Highlighter, ArrowUpRight, Layers, Circle, Diamond, Eraser, FileText, Frame, Hand, LayoutGrid, Minus, MousePointer2, PenLine, Redo2,
  Square, StickyNote, Type, Undo2, Workflow,
} from 'lucide-react';
import type { ComponentType, MouseEvent } from 'react';
import { STROKE_COLORS } from '../../shared/components';
import { redo, selectTool, setState, toggleLayer, undo, useStore, type Tool } from '../store';
import { ComponentLibrary } from './ComponentLibrary';

type IconT = ComponentType<{ size?: number; strokeWidth?: number }>;

const GROUPS: { tool: Tool; icon: IconT; label: string; key: string }[][] = [
  [
    { tool: 'select', icon: MousePointer2, label: 'Select', key: 'V' },
    { tool: 'hand', icon: Hand, label: 'Pan', key: 'H or hold Space' },
  ],
  [
    { tool: 'pen', icon: PenLine, label: 'Pen', key: 'P' },
    { tool: 'eraser', icon: Eraser, label: 'Eraser', key: 'E' },
  ],
  [
    { tool: 'rect', icon: Square, label: 'Box', key: 'R' },
    { tool: 'ellipse', icon: Circle, label: 'Ellipse', key: 'O' },
    { tool: 'diamond', icon: Diamond, label: 'Decision', key: 'D' },
    { tool: 'arrow', icon: ArrowUpRight, label: 'Arrow', key: 'A' },
    { tool: 'line', icon: Minus, label: 'Line', key: 'L' },
  ],
  [
    { tool: 'text', icon: Type, label: 'Text', key: 'T' },
    { tool: 'sticky', icon: StickyNote, label: 'Sticky note', key: 'S' },
    { tool: 'frame', icon: Frame, label: 'Frame', key: 'F' },
  ],
  [
    { tool: 'markdown', icon: FileText, label: 'Markdown block', key: 'M' },
    { tool: 'mermaid', icon: Workflow, label: 'Mermaid diagram', key: 'G' },
  ],
];

// On a document page: drawing tools only. Text, mermaid and sketch areas come from the "/" menu.
const PAGE_GROUPS: typeof GROUPS = [
  [{ tool: 'select', icon: MousePointer2, label: 'Write & select', key: 'V or Esc' }],
  [
    { tool: 'pen', icon: PenLine, label: 'Pen', key: 'P' },
    { tool: 'eraser', icon: Eraser, label: 'Eraser', key: 'E' },
  ],
  [
    { tool: 'rect', icon: Square, label: 'Box', key: 'R' },
    { tool: 'ellipse', icon: Circle, label: 'Circle', key: 'O' },
    { tool: 'diamond', icon: Diamond, label: 'Decision', key: 'D' },
    { tool: 'arrow', icon: ArrowUpRight, label: 'Arrow', key: 'A' },
  ],
  [
    { tool: 'text', icon: Type, label: 'Text label', key: 'T' },
  ],
  // Always on the annotation layer, whichever mode is on.
  [
    { tool: 'highlighter', icon: Highlighter, label: 'Highlighter', key: 'H' },
    { tool: 'sticky', icon: StickyNote, label: 'Margin note', key: 'S' },
  ],
];

/** Picking a tool leaves the cursor in the text, so writing can carry on there after an annotation. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Shown with a drawing tool on a page: does it draw on the page, or annotate on top? */
function ModeSwitch() {
  const layer = useStore((s) => s.layer);
  return (
    <div className="mode-switch no-canvas" onMouseDown={keepFocus} role="radiogroup" aria-label="Drawing or annotating">
      <button role="radio" aria-checked={layer === 'draw'} className={layer === 'draw' ? 'on' : ''} onClick={() => toggleLayer('draw')}><PenLine size={15} /> Draw</button>
      <button role="radio" aria-checked={layer === 'note'} className={layer === 'note' ? 'on note' : ''} onClick={() => toggleLayer('note')}><Layers size={15} /> Annotate</button>
      <span>{layer === 'draw' ? 'Takes its own space; text moves below' : 'On top; nothing moves'} <kbd>Tab</kbd></span>
    </div>
  );
}

const PEN_WIDTHS = [2, 3, 5, 9];
const HIGHLIGHT_COLORS = ['#facc15', '#4ade80', '#60a5fa', '#f472b6', '#fb923c'];
const HIGHLIGHT_WIDTHS = [10, 16, 24];

export function Toolbar() {
  const tool = useStore((s) => s.tool);
  const layer = useStore((s) => s.layer);
  const kind = useStore((s) => s.kind);
  const penKey = kind === 'doc' && layer === 'note' ? 'notePen' : 'pen';
  const pen = useStore((s) => s[penKey]);
  const hl = useStore((s) => s.highlighter);
  const groups = kind === 'doc' ? PAGE_GROUPS : GROUPS;
  const libraryOpen = useStore((s) => s.libraryOpen);

  return (
    <>
      <div className="toolbar no-canvas" onMouseDown={keepFocus}>
        {groups.map((g, i) => (
          <div className="tool-group" key={i}>
            {g.map(({ tool: t, icon: Icon, label, key }) => (
              <button
                key={t}
                className={`tool${tool === t ? ' active' : ''}`}
                onClick={() => (t === 'select' ? selectTool() : setState({ tool: t, libraryOpen: false, selection: [] }))}
                data-tip={`${label} · ${key}`}
              >
                <Icon size={18} strokeWidth={1.8} />
              </button>
            ))}
          </div>
        ))}
        <div className="tool-group">
          <button className={`tool${libraryOpen ? ' active' : ''}`} onClick={() => setState({ libraryOpen: !libraryOpen })} data-tip="Shapes & components">
            <LayoutGrid size={18} strokeWidth={1.8} />
          </button>
        </div>
        <div className="tool-group">
          <button className="tool" onClick={undo} data-tip="Undo · ⌘Z"><Undo2 size={18} strokeWidth={1.8} /></button>
          <button className="tool" onClick={redo} data-tip="Redo · ⇧⌘Z"><Redo2 size={18} strokeWidth={1.8} /></button>
        </div>
      </div>

      {kind === 'doc' && !['highlighter', 'sticky'].includes(tool) && (tool !== 'select' || layer === 'note') && <ModeSwitch />}

      {tool === 'pen' && (
        <div className="pen-panel no-canvas" onMouseDown={keepFocus}>
          {STROKE_COLORS.map((c) => (
            <button key={c} className={`swatch${pen.color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setState({ [penKey]: { ...pen, color: c } })} />
          ))}
          <div className="divider-v" />
          {PEN_WIDTHS.map((w) => (
            <button key={w} className={`width-btn${pen.width === w ? ' on' : ''}`} onClick={() => setState({ [penKey]: { ...pen, width: w } })}>
              <span style={{ width: w + 2, height: w + 2, background: pen.color }} />
            </button>
          ))}
        </div>
      )}

      {tool === 'highlighter' && (
        <div className="pen-panel no-canvas" onMouseDown={keepFocus}>
          {HIGHLIGHT_COLORS.map((c) => (
            <button key={c} className={`swatch${hl.color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setState({ highlighter: { ...hl, color: c } })} />
          ))}
          <div className="divider-v" />
          {HIGHLIGHT_WIDTHS.map((w) => (
            <button key={w} className={`width-btn${hl.width === w ? ' on' : ''}`} onClick={() => setState({ highlighter: { ...hl, width: w } })}>
              <span style={{ width: w * 0.8, height: w * 0.8, background: hl.color, opacity: 0.6, borderRadius: 3 }} />
            </button>
          ))}
        </div>
      )}

      {libraryOpen && <ComponentLibrary />}
    </>
  );
}
