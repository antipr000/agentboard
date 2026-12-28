// Floating style bar for the current selection.
import {
  AlignCenter, AlignLeft, ArrowLeft, ArrowRight, BringToFront, Bold, Copy, CornerDownRight, SendToBack, Slash, Spline, Trash2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { FILL_COLORS, STICKY_COLORS, STROKE_COLORS } from '../../shared/components';
import type { ConnectorEl, El, Style } from '../../shared/types';
import { cloneElements } from '../factory';
import { commit, deleteSelection, getState, setState, upsert, useStore } from '../store';

const STROKED = new Set(['rect', 'ellipse', 'diamond', 'path', 'connector']);
const FILLED = new Set(['rect', 'ellipse', 'diamond', 'frame']);
const TEXTY = new Set(['rect', 'ellipse', 'diamond', 'text', 'sticky', 'connector']);

const kindOf = (el: El): 'shape' | 'connector' | 'text' | null =>
  el.type === 'connector' ? 'connector' : el.type === 'text' ? 'text' : ['rect', 'ellipse', 'diamond'].includes(el.type) ? 'shape' : null;

export function StylePanel() {
  const selection = useStore((s) => s.selection);
  const elements = useStore((s) => s.elements);
  const sel = elements.filter((e) => selection.includes(e.id));
  if (!sel.length) return null;

  const types = new Set(sel.map((e) => e.type));
  const first = sel[0];
  const has = (set: Set<string>) => sel.some((e) => set.has(e.type));
  const conns = sel.filter((e): e is ConnectorEl => e.type === 'connector');

  function setStyle(patch: Partial<Style>, only?: Set<string>) {
    const changed = sel.filter((e) => !only || only.has(e.type)).map((e) => ({ ...e, style: { ...e.style, ...patch } }) as El);
    commit(upsert(changed));
    // Remember the choice so the next shape of that kind starts the same way.
    const last = { ...getState().lastStyle };
    for (const e of changed) {
      const k = kindOf(e);
      if (k) last[k] = { ...last[k], ...patch };
    }
    setState({ lastStyle: last });
  }

  function setConn(patch: Partial<ConnectorEl>) {
    commit(upsert(conns.map((c) => ({ ...c, ...patch }))));
    if (patch.style) setState({ lastStyle: { ...getState().lastStyle, connector: { ...getState().lastStyle.connector, ...patch.style } } });
  }

  return (
    <div className="style-panel no-canvas" onPointerDown={(e) => e.stopPropagation()}>
      {has(STROKED) && (
        <Group label={types.has('path') && types.size === 1 ? 'Ink' : 'Line'}>
          {STROKE_COLORS.map((c) => (
            <button key={c} className={`swatch${first.style.stroke === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setStyle({ stroke: c }, STROKED)} />
          ))}
        </Group>
      )}
      {has(FILLED) && (
        <Group label="Fill">
          {FILL_COLORS.map((c) => (
            <button key={c} className={`swatch${first.style.fill === c ? ' on' : ''}${c === 'none' ? ' none' : ''}`} style={{ background: c === 'none' ? undefined : c }} onClick={() => setStyle({ fill: c }, FILLED)} title={c === 'none' ? 'No fill' : undefined} />
          ))}
        </Group>
      )}
      {types.has('sticky') && (
        <Group label="Note">
          {STICKY_COLORS.map((c) => (
            <button key={c} className={`swatch${first.style.fill === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setStyle({ fill: c }, new Set(['sticky']))} />
          ))}
        </Group>
      )}
      {types.has('text') && (
        <Group label="Color">
          {STROKE_COLORS.map((c) => (
            <button key={c} className={`swatch${first.style.textColor === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setStyle({ textColor: c }, new Set(['text']))} />
          ))}
        </Group>
      )}
      {has(STROKED) && (
        <Group label="Weight">
          {[1, 2, 3, 5].map((w) => (
            <button key={w} className={`seg${first.style.strokeWidth === w ? ' on' : ''}`} onClick={() => setStyle({ strokeWidth: w }, STROKED)} title={`${w}px`}>
              <span className="weight-line" style={{ height: w }} />
            </button>
          ))}
          {!types.has('path') && (['solid', 'dashed', 'dotted'] as const).map((d) => (
            <button key={d} className={`seg${first.style.dash === d ? ' on' : ''}`} onClick={() => setStyle({ dash: d }, STROKED)} title={d}>
              <span className={`dash-line ${d}`} />
            </button>
          ))}
        </Group>
      )}
      {has(TEXTY) && (
        <Group label="Text">
          {[[13, 'S'], [16, 'M'], [20, 'L'], [28, 'XL']].map(([size, l]) => (
            <button key={l} className={`seg txt${first.style.fontSize === size ? ' on' : ''}`} onClick={() => setStyle({ fontSize: size as number }, TEXTY)}>{l}</button>
          ))}
          <button className={`seg${first.style.bold ? ' on' : ''}`} onClick={() => setStyle({ bold: !first.style.bold }, TEXTY)} title="Bold"><Bold size={14} /></button>
          {types.has('text') && (
            <>
              <button className={`seg${first.style.align === 'left' ? ' on' : ''}`} onClick={() => setStyle({ align: 'left' }, new Set(['text']))} title="Align left"><AlignLeft size={14} /></button>
              <button className={`seg${first.style.align === 'center' ? ' on' : ''}`} onClick={() => setStyle({ align: 'center' }, new Set(['text']))} title="Center"><AlignCenter size={14} /></button>
            </>
          )}
        </Group>
      )}
      {conns.length > 0 && (
        <Group label="Route">
          <Seg on={conns[0].routing === 'straight'} onClick={() => setConn({ routing: 'straight' })} title="Straight"><Slash size={14} /></Seg>
          <Seg on={conns[0].routing === 'elbow'} onClick={() => setConn({ routing: 'elbow' })} title="Elbow"><CornerDownRight size={14} /></Seg>
          <Seg on={conns[0].routing === 'curved'} onClick={() => setConn({ routing: 'curved' })} title="Curved"><Spline size={14} /></Seg>
          <Seg on={conns[0].startArrow === 'arrow'} onClick={() => setConn({ startArrow: conns[0].startArrow === 'arrow' ? 'none' : 'arrow' })} title="Arrow at start"><ArrowLeft size={14} /></Seg>
          <Seg on={conns[0].endArrow === 'arrow'} onClick={() => setConn({ endArrow: conns[0].endArrow === 'arrow' ? 'none' : 'arrow' })} title="Arrow at end"><ArrowRight size={14} /></Seg>
        </Group>
      )}
      <Group>
        <Seg onClick={() => commit([{ op: 'front', ids: selection }])} title="Bring to front · ⌘]"><BringToFront size={15} /></Seg>
        <Seg onClick={() => commit([{ op: 'back', ids: selection }])} title="Send to back · ⌘["><SendToBack size={15} /></Seg>
        <Seg onClick={() => { const c = cloneElements(sel, 24, 24); commit(upsert(c)); setState({ selection: c.map((x) => x.id) }); }} title="Duplicate · ⌘D"><Copy size={15} /></Seg>
        <Seg onClick={deleteSelection} title="Delete · ⌫"><Trash2 size={15} /></Seg>
      </Group>
    </div>
  );
}

function Group({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="sp-group">
      {label && <span className="sp-label">{label}</span>}
      <div className="sp-row">{children}</div>
    </div>
  );
}

function Seg({ on, onClick, title, children }: { on?: boolean; onClick: () => void; title: string; children: ReactNode }) {
  return <button className={`seg${on ? ' on' : ''}`} onClick={onClick} title={title}>{children}</button>;
}
