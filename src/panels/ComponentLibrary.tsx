// Lucidchart-style library: drag a shape or component onto the board, or click to drop it in the middle.
import { Circle, Diamond, FileText, Frame, Square, StickyNote, Type, Workflow, X } from 'lucide-react';
import { useState } from 'react';
import { COMPONENTS } from '../../shared/components';
import type { El } from '../../shared/types';
import { newComponent, newMarkdown, newMermaid, newShape } from '../factory';
import { NodeIcon } from '../Icon';
import { commit, getState, setState, upsert } from '../store';

const BASIC = [
  { shape: 'rect', name: 'Box', icon: Square },
  { shape: 'ellipse', name: 'Ellipse', icon: Circle },
  { shape: 'diamond', name: 'Decision', icon: Diamond },
  { shape: 'text', name: 'Text', icon: Type },
  { shape: 'sticky', name: 'Sticky', icon: StickyNote },
  { shape: 'frame', name: 'Frame', icon: Frame },
  { shape: 'markdown', name: 'Markdown', icon: FileText },
  { shape: 'mermaid', name: 'Mermaid', icon: Workflow },
] as const;

const SIZES: Record<string, [number, number]> = { rect: [170, 80], ellipse: [150, 90], diamond: [170, 110], text: [120, 26], sticky: [200, 170], frame: [520, 340] };

function viewCenter() {
  const { camera } = getState();
  const canvas = document.querySelector('.canvas')!.getBoundingClientRect();
  // Nudge each drop a little so repeated clicks don't stack exactly.
  const jitter = (Math.random() - 0.5) * 60;
  return { x: (canvas.width / 2 - camera.x) / camera.z + jitter, y: (canvas.height / 2 - camera.y) / camera.z + jitter };
}

function place(el: El) {
  commit(upsert([el]));
  setState({ selection: [el.id], tool: 'select' });
}

export function ComponentLibrary() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const comps = COMPONENTS.filter((c) => !q || c.name.toLowerCase().includes(q) || c.kind.includes(q) || c.group.toLowerCase().includes(q));
  const groups = [...new Set(comps.map((c) => c.group))];
  const basics = BASIC.filter((b) => !q || b.name.toLowerCase().includes(q));

  const addShape = (shape: string) => {
    const c = viewCenter();
    if (shape === 'markdown') return place(newMarkdown(c.x - 190, c.y - 120));
    if (shape === 'mermaid') return place(newMermaid(c.x - 230, c.y - 150));
    const [w, h] = SIZES[shape];
    const el = newShape(shape as 'rect', c.x - w / 2, c.y - h / 2, w, h);
    if (shape === 'text') el.label = 'Text';
    place(el);
  };

  return (
    <div className="library no-canvas">
      <div className="library-head">
        <input autoFocus placeholder="Search shapes and components" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="icon-btn" onClick={() => setState({ libraryOpen: false })} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="library-body">
        {basics.length > 0 && (
          <section>
            <h4>Basics</h4>
            <div className="lib-grid">
              {basics.map((b) => (
                <button
                  key={b.shape}
                  className="lib-item"
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('application/x-agentboard-shape', b.shape)}
                  onClick={() => addShape(b.shape)}
                >
                  <b.icon size={22} strokeWidth={1.6} />
                  <span>{b.name}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {groups.map((g) => (
          <section key={g}>
            <h4>{g}</h4>
            <div className="lib-grid">
              {comps.filter((c) => c.group === g).map((c) => (
                <button
                  key={c.kind}
                  className="lib-item"
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('application/x-agentboard-component', c.kind)}
                  onClick={() => { const p = viewCenter(); place(newComponent(c.kind, p.x, p.y)); }}
                >
                  <span className="lib-tile" style={{ background: `${c.color}1f`, borderColor: `${c.color}66` }}>
                    <NodeIcon node={c.icon} size={18} color={c.color} />
                  </span>
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
        {!basics.length && !comps.length && <div className="lib-empty">Nothing matches “{query}”.</div>}
      </div>
    </div>
  );
}
