// Draws one board element. Every element lives in the same world layer, so stacking order
// is simply the order of the element list.
import { memo, type CSSProperties } from 'react';
import { componentKind } from '../../shared/components';
import { arrowHead, freehandPath, routeConnector, type ElMap } from '../../shared/geometry';
import type { ConnectorEl, El, Style } from '../../shared/types';
import { NodeIcon } from '../Icon';
import { MarkdownView, MermaidView } from './blocks';

function dash(s: Style) {
  if (s.dash === 'dashed') return `${s.strokeWidth * 4} ${s.strokeWidth * 3}`;
  if (s.dash === 'dotted') return `0.1 ${s.strokeWidth * 2.5}`;
  return undefined;
}

const labelStyle = (s: Style): CSSProperties => ({
  fontSize: s.fontSize,
  color: s.textColor,
  textAlign: s.align,
  fontWeight: s.bold ? 600 : 400,
  justifyContent: s.align === 'left' ? 'flex-start' : 'center',
});

interface Props {
  el: El;
  editing: boolean;
  flash: boolean;
  // Connectors re-render when the shapes they attach to move.
  startEl?: El;
  endEl?: El;
  map: ElMap;
  lanes?: string;
}

function ElementViewInner({ el, editing, flash, map }: Props) {
  const s = el.style;
  const cls = `el el-${el.type}${flash ? ' flash' : ''}${el.author === 'agent' ? ' by-agent' : ''}`;
  const box: CSSProperties = { left: el.x, top: el.y, width: el.w, height: el.h };
  const label = !editing && el.label ? <div className="label" style={labelStyle(s)}>{el.label}</div> : null;
  const fill = s.fill === 'none' ? 'transparent' : s.fill;
  const sw = s.strokeWidth;

  switch (el.type) {
    case 'rect':
    case 'ellipse':
    case 'diamond': {
      const inset = sw / 2;
      const w = Math.max(el.w - sw, 1), h = Math.max(el.h - sw, 1);
      const shape =
        el.type === 'rect' ? <rect x={inset} y={inset} width={w} height={h} rx={10} />
        : el.type === 'ellipse' ? <ellipse cx={el.w / 2} cy={el.h / 2} rx={w / 2} ry={h / 2} />
        : <path d={`M ${el.w / 2} ${inset} L ${el.w - inset} ${el.h / 2} L ${el.w / 2} ${el.h - inset} L ${inset} ${el.h / 2} Z`} strokeLinejoin="round" />;
      return (
        <div data-id={el.id} className={cls} style={box}>
          <svg className="shape" width={el.w} height={el.h} fill={fill} stroke={s.stroke} strokeWidth={sw} strokeDasharray={dash(s)} strokeLinecap="round">
            {shape}
          </svg>
          {label && <div className={`label-wrap${el.type === 'diamond' ? ' narrow' : ''}`}>{label}</div>}
        </div>
      );
    }
    case 'text':
      return (
        <div data-id={el.id} className={cls} style={{ ...box, height: 'auto', minHeight: el.h }}>
          {!editing && <div className="text-body" style={labelStyle(s)}>{el.label || ' '}</div>}
        </div>
      );
    case 'sticky':
      return (
        <div data-id={el.id} className={cls} style={{ ...box, background: fill }}>
          {!editing && <div className="sticky-body" style={{ fontSize: s.fontSize, color: s.textColor, fontWeight: s.bold ? 600 : 400 }}>{el.label}</div>}
          {el.author === 'agent' && <span className="agent-tag">Agent</span>}
        </div>
      );
    case 'frame':
      return (
        <div className={cls} style={box}>
          <svg className="frame-svg" width={el.w} height={el.h}>
            <rect x={0.75} y={0.75} width={el.w - 1.5} height={el.h - 1.5} rx={12} fill={fill} fillOpacity={0.6} stroke={s.stroke} strokeWidth={1.5} strokeDasharray="6 4" />
            <rect data-id={el.id} className="frame-hit" x={0} y={0} width={el.w} height={el.h} rx={12} />
          </svg>
          <div data-id={el.id} className="frame-title" style={{ color: s.textColor }}>{editing ? ' ' : el.label || 'Frame'}</div>
        </div>
      );
    case 'component': {
      const c = componentKind(el.kind);
      const tile = Math.max(24, Math.min(el.w, el.h - 24));
      return (
        <div data-id={el.id} className={cls} style={box}>
          <div className="comp-tile" style={{ width: tile, height: tile, borderColor: c.color, background: `${c.color}1f`, borderRadius: tile * 0.22 }}>
            <NodeIcon node={c.icon} size={tile * 0.54} color={c.color} />
          </div>
          {!editing && <div className="comp-label" style={{ color: s.textColor }}>{el.label || c.name}</div>}
        </div>
      );
    }
    case 'path':
      return (
        <svg className={`${cls} world-svg`} width={1} height={1}>
          <path data-id={el.id} className={`stroke-hit${(s.opacity ?? 1) < 1 ? ' highlight' : ''}`} transform={`translate(${el.x} ${el.y})`} d={freehandPath(el)} fill={s.stroke} fillOpacity={s.opacity ?? 1} />
        </svg>
      );
    case 'connector':
      return <ConnectorView el={el} map={map} cls={cls} editing={editing} />;
    case 'markdown':
      return (
        <div data-id={el.id} className={cls} style={box}>
          {!editing && <MarkdownView content={el.content} />}
        </div>
      );
    case 'mermaid':
      return (
        <div data-id={el.id} className={cls} style={box}>
          <div className="block-tag">Mermaid</div>
          {!editing && <MermaidView source={el.source} />}
        </div>
      );
  }
}

function ConnectorView({ el, map, cls, editing }: { el: ConnectorEl; map: ElMap; cls: string; editing: boolean }) {
  const r = routeConnector(el, map);
  const s = el.style;
  const size = 8 + s.strokeWidth * 2;
  return (
    <>
      <svg className={`${cls} world-svg`} width={1} height={1}>
        <g data-id={el.id}>
          <path className="hit" d={r.d} />
          <path d={r.d} fill="none" stroke={s.stroke} strokeWidth={s.strokeWidth} strokeDasharray={dash(s)} strokeLinecap="round" strokeLinejoin="round" />
          {el.endArrow === 'arrow' && <path d={arrowHead(r.end, r.endAngle, size)} fill={s.stroke} stroke={s.stroke} strokeWidth={1} strokeLinejoin="round" />}
          {el.startArrow === 'arrow' && <path d={arrowHead(r.start, r.startAngle, size)} fill={s.stroke} stroke={s.stroke} strokeWidth={1} strokeLinejoin="round" />}
        </g>
      </svg>
      {el.label && !editing && (
        <div data-id={el.id} className="conn-label" style={{ left: r.mid.x, top: r.mid.y, color: s.textColor }}>{el.label}</div>
      )}
    </>
  );
}

export const ElementView = memo(ElementViewInner, (a, b) =>
  a.el === b.el && a.editing === b.editing && a.flash === b.flash && a.startEl === b.startEl && a.endEl === b.endEl &&
  // Arrows between the same two shapes share lanes, so re-check them when the set of arrows changes.
  (a.el.type !== 'connector' || a.lanes === b.lanes));
