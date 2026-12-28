// Renders a page to a standalone SVG. Used for PNG snapshots agents look at, and for export.
import { componentKind, type IconNode } from './components';
import { arrowHead, contentBounds, freehandPath, routeConnector, toMap } from './geometry';
import type { El, Page, Style } from './types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const FONT = "Inter, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "'SF Mono', Menlo, Consolas, monospace";

function dashArray(s: Style) {
  if (s.dash === 'dashed') return ` stroke-dasharray="${s.strokeWidth * 4} ${s.strokeWidth * 3}"`;
  if (s.dash === 'dotted') return ` stroke-dasharray="0.1 ${s.strokeWidth * 2.5}" stroke-linecap="round"`;
  return '';
}

/** Rough word wrap: SVG has no automatic line breaking. */
export function wrapText(text: string, width: number, fontSize: number): string[] {
  const maxChars = Math.max(4, Math.floor(width / (fontSize * 0.56)));
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if ((line + ' ' + word).trim().length > maxChars && line) {
        lines.push(line);
        line = word;
      } else line = (line + ' ' + word).trim();
    }
    lines.push(line);
  }
  return lines;
}

function textBlock(text: string, x: number, y: number, w: number, h: number, s: Style, opts: { valign?: 'middle' | 'top'; color?: string; font?: string; size?: number } = {}) {
  const size = opts.size ?? s.fontSize;
  const lines = wrapText(text, w - 16, size);
  const lh = size * 1.3;
  const total = lines.length * lh;
  const top = opts.valign === 'top' ? y + 10 + size : y + h / 2 - total / 2 + size * 0.95;
  const anchor = s.align === 'left' ? 'start' : 'middle';
  const tx = s.align === 'left' ? x + 10 : x + w / 2;
  return lines
    .map((l, i) => `<text x="${tx}" y="${top + i * lh}" font-family="${opts.font ?? FONT}" font-size="${size}" font-weight="${s.bold ? 600 : 400}" fill="${opts.color ?? s.textColor}" text-anchor="${anchor}">${esc(l)}</text>`)
    .join('');
}

function icon(node: IconNode, x: number, y: number, size: number, color: string) {
  const inner = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${v}"`).join(' ')}/>`)
    .join('');
  return `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
}

export function renderElementSvg(el: El, map: Map<string, El>): string {
  const s = el.style;
  const fill = s.fill === 'none' ? 'none' : s.fill;
  const stroke = `stroke="${s.stroke}" stroke-width="${s.strokeWidth}"${dashArray(s)}`;
  const { x, y, w, h } = el;
  const label = el.label ? textBlock(el.label, x, y, w, h, s) : '';

  switch (el.type) {
    case 'rect':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" ${stroke}/>${label}`;
    case 'ellipse':
      return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}" ${stroke}/>${label}`;
    case 'diamond':
      return `<path d="M ${x + w / 2} ${y} L ${x + w} ${y + h / 2} L ${x + w / 2} ${y + h} L ${x} ${y + h / 2} Z" stroke-linejoin="round" fill="${fill}" ${stroke}/>${label}`;
    case 'text':
      return el.label ? textBlock(el.label, x, y, w, h, s, { valign: 'top' }) : '';
    case 'sticky':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${s.fill === 'none' ? '#fef08a' : s.fill}"/>${el.label ? textBlock(el.label, x, y, w, h, { ...s, align: 'left' }, { valign: 'top' }) : ''}`;
    case 'frame':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${fill === 'none' ? 'none' : fill}" fill-opacity="0.5" stroke="${s.stroke}" stroke-width="1.5" stroke-dasharray="6 4"/>` +
        (el.label ? `<text x="${x + 12}" y="${y - 8}" font-family="${FONT}" font-size="14" font-weight="600" fill="${s.textColor}">${esc(el.label)}</text>` : '');
    case 'component': {
      const c = componentKind(el.kind);
      const tile = Math.min(w, h - 22, 64);
      const tx = x + (w - tile) / 2;
      return `<rect x="${tx}" y="${y}" width="${tile}" height="${tile}" rx="${tile * 0.22}" fill="${c.color}" fill-opacity="0.12" stroke="${c.color}" stroke-width="1.5"/>` +
        icon(c.icon, tx + tile * 0.22, y + tile * 0.22, tile * 0.56, c.color) +
        `<text x="${x + w / 2}" y="${y + tile + 18}" font-family="${FONT}" font-size="13" font-weight="500" fill="${s.textColor}" text-anchor="middle">${esc(el.label || c.name)}</text>`;
    }
    case 'path':
      return `<path transform="translate(${x} ${y})" d="${freehandPath(el)}" fill="${s.stroke}" fill-opacity="${s.opacity ?? 1}"/>`;
    case 'connector': {
      const r = routeConnector(el, map);
      const size = 8 + s.strokeWidth * 2;
      let out = `<path d="${r.d}" fill="none" stroke-linecap="round" stroke-linejoin="round" ${stroke}/>`;
      if (el.endArrow === 'arrow') out += `<path d="${arrowHead(r.end, r.endAngle, size)}" fill="${s.stroke}" stroke="${s.stroke}" stroke-width="1" stroke-linejoin="round"/>`;
      if (el.startArrow === 'arrow') out += `<path d="${arrowHead(r.start, r.startAngle, size)}" fill="${s.stroke}" stroke="${s.stroke}" stroke-width="1" stroke-linejoin="round"/>`;
      if (el.label) {
        const lw = Math.min(260, el.label.length * 7.5 + 16);
        out += `<rect x="${r.mid.x - lw / 2}" y="${r.mid.y - 12}" width="${lw}" height="24" rx="6" fill="#ffffff"/>` +
          `<text x="${r.mid.x}" y="${r.mid.y + 5}" font-family="${FONT}" font-size="13" fill="${s.textColor}" text-anchor="middle">${esc(el.label)}</text>`;
      }
      return out;
    }
    case 'markdown': {
      const lines = el.content.split('\n').slice(0, Math.floor((h - 20) / 19));
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="#e5e7eb"/>` +
        lines.map((l, i) => {
          const heading = /^#{1,3}\s/.test(l);
          const text = l.replace(/^#{1,6}\s*/, '').replace(/\*\*/g, '');
          return `<text x="${x + 14}" y="${y + 26 + i * 19}" font-family="${FONT}" font-size="${heading ? 15 : 13}" font-weight="${heading ? 600 : 400}" fill="#1f2937">${esc(text.slice(0, Math.floor(w / 7.2)))}</text>`;
        }).join('');
    }
    case 'mermaid': {
      const lines = el.source.split('\n').slice(0, Math.floor((h - 40) / 17));
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#fafafa" stroke="#e5e7eb"/>` +
        `<text x="${x + 14}" y="${y + 22}" font-family="${FONT}" font-size="11" font-weight="600" fill="#6b7280">MERMAID</text>` +
        lines.map((l, i) => `<text x="${x + 14}" y="${y + 44 + i * 17}" font-family="${MONO}" font-size="12" fill="#374151">${esc(l.slice(0, Math.floor(w / 7.4)))}</text>`).join('');
    }
  }
}

export function renderPageSvg(page: Page, opts: { padding?: number; background?: string } = {}): { svg: string; width: number; height: number } {
  const pad = opts.padding ?? 40;
  const b = contentBounds(page.elements) ?? { x: 0, y: 0, w: 400, h: 300 };
  // Leave room for frame titles drawn above their box.
  const x = b.x - pad, y = b.y - pad - 20, width = Math.max(b.w + pad * 2, 200), height = Math.max(b.h + pad * 2 + 20, 150);
  const map = toMap(page.elements);
  const body = page.elements.map((el) => renderElementSvg(el, map)).join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">` +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${opts.background ?? '#ffffff'}"/>${body}</svg>`;
  return { svg, width, height };
}
