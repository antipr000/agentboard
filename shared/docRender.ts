// Reading and picturing document pages for agents: the text top to bottom, with every mark
// listed under the line it is attached to, and a PNG-ready SVG of the sheet with its ink.
import { describePage } from './analyze';
import { componentKind } from './components';
import { docLines, estimateLayout, markedText, plainText, TITLE_HEIGHT, type Line } from './doc';
import { contentBounds, elBounds, pinPoint, toMap, translated } from './geometry';
import { renderElementSvg } from './svg';
import { PAPER, type DocNode, type El, type Page, type PageLayout } from './types';

const q = (s: string) => `"${s.replace(/\s+/g, ' ').trim().slice(0, 120)}"`;

/** Block positions: the browser's layout where it has one, estimates for anything newer. */
export function positions(doc: DocNode, layout?: PageLayout) {
  const est = estimateLayout(doc);
  const map = new Map(est.blocks.map((b) => [b.id, b]));
  if (layout) {
    const known = new Map(layout.blocks.map((b) => [b.id, b]));
    // Shift estimates so new blocks land after the last block the browser measured.
    let shift = 0;
    for (const b of est.blocks) {
      const k = known.get(b.id);
      if (k) { shift = k.top - b.top; map.set(b.id, k); }
      else map.set(b.id, { ...b, top: b.top + shift });
    }
  }
  return map;
}

function lineAtY(lines: Line[], pos: Map<string, { top: number; height: number }>, y: number): number {
  let best = 0, bestD = Infinity;
  lines.forEach((l, i) => {
    const p = l.bid ? pos.get(l.bid) : undefined;
    if (!p) return;
    const d = y < p.top ? p.top - y : y > p.top + p.height ? y - p.top - p.height : 0;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

function side(el: El, drawing = false): string {
  const cx = el.x + el.w / 2;
  if (cx < PAPER.margin - 8) return 'in the left margin';
  if (el.x > PAPER.margin + PAPER.column - 8) return 'in the right margin';
  return drawing ? 'over the drawing' : 'over the text';
}

export function describeDoc(page: Page): string {
  const doc = page.doc ?? { type: 'doc', content: [] };
  const lines = docLines(doc);
  const pos = positions(doc, page.layout);
  const lineOf = new Map<string, number>();
  lines.forEach((l, i) => l.ids.forEach((id) => lineOf.set(id, i)));
  const map = toMap(page.elements);
  const nameOf = (el?: El) => !el ? 'something' : el.type === 'component' ? (el.label || componentKind(el.kind).name) : el.label?.trim() ? q(el.label) : `${el.type} [${el.id}]`;

  // File pages: which line of the file each top-level block starts on.
  const fileLine = new Map<string, number>();
  if (page.file) {
    let at = 1 + (page.file.lead.match(/\n/g)?.length ?? 0);
    for (const b of page.file.blocks) { fileLine.set(b.bid, at); at += (b.src + b.gap).split('\n').length - 1; }
  }

  const annotations = new Map<number, El[]>();
  const sketches = new Map<number, El[]>();
  const detached = page.elements.filter((e) => e.detached);
  for (const el of page.elements) {
    if (el.detached) continue;
    let bid = el.anchor?.blockId;
    if (!bid && el.type === 'connector') bid = map.get(el.start.elementId ?? '')?.anchor?.blockId ?? map.get(el.end.elementId ?? '')?.anchor?.blockId;
    const i = bid !== undefined && lineOf.has(bid) ? lineOf.get(bid)! : lineAtY(lines, pos, elBounds(el, map).y);
    const target = lines[i]?.node.type === 'sketch' && el.layer !== 'note' ? sketches : annotations;
    target.set(i, [...(target.get(i) ?? []), el]);
  }

  const where = (pt: { x: number; y: number; elementId?: string }) => {
    if (pt.elementId) return nameOf(map.get(pt.elementId));
    const l = lines[lineAtY(lines, pos, pt.y)];
    return l ? `the line ${q(plainText(l.node) || l.md)} [${l.bid}]` : 'the page';
  };

  const describeMark = (el: El): string => {
    const words = el.anchor?.markId ? markedText(doc, el.anchor.markId) : '';
    // An annotation on a drawing: say which shapes it is on.
    const onDrawing = lines[lineOf.get(el.anchor?.blockId ?? '') ?? -1]?.node.type === 'sketch';
    const b = elBounds(el, map);
    const on = !onDrawing || words || el.type === 'connector' ? [] : page.elements.filter((d) => {
      if (d === el || d.layer === 'note' || d.detached || d.type === 'path' || d.type === 'connector' || d.anchor?.blockId !== el.anchor?.blockId) return false;
      const w = Math.min(b.x + b.w, d.x + d.w) - Math.max(b.x, d.x), h = Math.min(b.y + b.h, d.y + d.h) - Math.max(b.y - 12, d.y);
      return w > Math.min(b.w, d.w) * 0.4 && h > 0;
    });
    const place = on.length ? `on ${on.map(nameOf).join(', ')} in the drawing` : side(el, onDrawing);
    const about = words ? `around ${q(words)}` : place;
    const by = el.author === 'agent' ? ' (yours)' : '';
    switch (el.type) {
      case 'path': {
        if ((el.style.opacity ?? 1) < 1) return words ? `highlighted ${q(words)}${by}` : `highlighter stroke ${place}${by}`;
        const shape = el.h < 18 && el.w > 30 ? 'underline' : el.w > 24 && el.h > 18 && Math.abs(el.points[0][0] - el.points.at(-1)![0]) < el.w * 0.25 && Math.abs(el.points[0][1] - el.points.at(-1)![1]) < el.h * 0.35 ? 'circle' : 'pen mark';
        return `${shape} ${words ? (shape === 'underline' ? `under ${q(words)}` : about) : place}${by}`;
      }
      case 'sticky': return `note ${place}${words ? ` about ${q(words)}` : ''}: ${q(el.label ?? '')}${el.author === 'agent' ? ' (from you, the agent)' : ''}`;
      case 'text': return `handwritten-style text ${place}: ${q(el.label ?? '')}${by}`;
      case 'connector': return `arrow from ${where(el.start)} to ${where(el.end)}${el.label ? ` labeled ${q(el.label)}` : ''}${by}`;
      case 'component': return `component ${nameOf(el)} ${side(el)}${by}`;
      default: return `${el.type === 'diamond' ? 'diamond' : el.type === 'ellipse' ? 'circle' : 'box'} ${about}${el.label ? ` labeled ${q(el.label)}` : ''}${by}`;
    }
  };

  const L: string[] = [];
  L.push(`# ${page.icon} ${page.title}`);
  L.push(`page_id: ${page.id} · document page · version ${page.version}`);
  if (page.file) L.push(`file: ${page.file.path}${page.file.missing ? ' (missing: it was moved or deleted)' : ''} · This page is that markdown file. Change the text with edit_text or by editing the file itself; the marks find their words again. L numbers are lines in the file. Drawings and marks are not in the file.`);
  L.push('Read top to bottom. Each line starts with its block id [..]. Marks the user drew (✎) are listed under the line they are pinned to; their [ids] work with update_elements / delete_elements. Call view_page to see handwriting and drawings.');
  L.push('');
  lines.forEach((l, i) => {
    if (!l.md.trim() && !annotations.get(i)?.length && l.node.type === 'paragraph') return;
    const md = l.md.includes('\n') ? l.md.split('\n').map((x, k) => (k ? '    ' + x : x)).join('\n') : l.md;
    const ln = l.ids.map((id) => fileLine.get(id)).find((x) => x !== undefined);
    L.push(`[${l.bid ?? '-'}]${ln ? ` L${ln}` : ''} ${md || '(empty line)'}`);
    const sk = sketches.get(i);
    if (l.node.type === 'sketch') {
      if (!sk?.length) L.push('    (empty sketch area)');
      else {
        const body = describePage({ ...page, kind: 'board', elements: sk }).split('\n').slice(3).filter((x, k, a) => x || a[k - 1]);
        for (const b of body) L.push('    ' + b.replace(/^## /, '▸ '));
      }
    }
    for (const el of annotations.get(i) ?? []) L.push(`    ✎ [${el.id}] ${describeMark(el)}`);
  });
  if (!lines.length) L.push('(empty page)');
  if (detached.length) {
    L.push('', '## Marks whose text is gone', 'The user made these on text that has since been removed or fully rewritten. Check whether they were dealt with.');
    for (const el of detached) L.push(`    ✎ [${el.id}] ${el.type === 'sticky' || el.type === 'text' ? `note ${q(el.label ?? '')}` : el.type === 'path' ? ((el.style.opacity ?? 1) < 1 ? 'highlight' : 'pen mark') : el.type}${el.author === 'agent' ? ' (yours)' : ''}, was on ${q(el.detached!.text)}`);
  }
  return L.join('\n');
}

// ---- Picture ---------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const FONT = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const stripMd = (s: string) => s.replace(/\*\*|__|~~|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

export function renderDocSvg(page: Page): { svg: string; width: number; height: number } {
  const doc = page.doc ?? { type: 'doc', content: [] };
  const lines = docLines(doc);
  const pos = positions(doc, page.layout);
  const x0 = PAPER.margin;
  const parts: string[] = [];
  const markPos = new Map<string, { x: number; y: number }>();

  if (!page.file) parts.push(`<text x="${x0}" y="${PAPER.top + 52}" font-family="${FONT}" font-size="34" font-weight="700" fill="#37352f">${esc(`${page.title}`)}</text>`);
  let bottom = PAPER.top + TITLE_HEIGHT;
  for (const l of lines) {
    const p = l.bid ? pos.get(l.bid) : undefined;
    if (!p) continue;
    const n = l.node;
    const top = p.top;
    bottom = Math.max(bottom, top + p.height);
    if (n.type === 'sketch') {
      if (!n.attrs?.auto) parts.push(`<rect x="${x0 - 12}" y="${top + 6}" width="${PAPER.column + 24}" height="${(n.attrs?.height ?? 320)}" rx="10" fill="#fafaf9" stroke="#e7e5e4" stroke-dasharray="5 4"/>`);
      continue;
    }
    if (n.type === 'horizontalRule') { parts.push(`<line x1="${x0}" x2="${x0 + PAPER.column}" y1="${top + 13}" y2="${top + 13}" stroke="#e5e5e5"/>`); continue; }
    if (n.type === 'mermaid' || n.type === 'codeBlock' || n.type === 'rawBlock') {
      const src: string = n.type === 'codeBlock' ? plainText(n) : n.attrs?.source ?? '';
      const rows = src.split('\n').slice(0, 14);
      parts.push(`<rect x="${x0}" y="${top + 4}" width="${PAPER.column}" height="${p.height - 8}" rx="8" fill="#f7f6f3"/>`);
      if (n.type === 'mermaid') parts.push(`<text x="${x0 + 14}" y="${top + 24}" font-family="${FONT}" font-size="11" font-weight="600" fill="#9ca3af">MERMAID</text>`);
      rows.forEach((r, k) => parts.push(`<text x="${x0 + 14}" y="${top + (n.type === 'mermaid' ? 44 : 26) + k * 19}" font-family="Menlo, monospace" font-size="13" fill="#37352f">${esc(r.slice(0, 90))}</text>`));
      continue;
    }
    const level = n.type === 'heading' ? n.attrs?.level ?? 1 : 0;
    const size = level === 1 ? 30 : level === 2 ? 24 : level === 3 ? 20 : 16;
    // List markers and quote bars come from the markdown line; the words come from the text itself.
    const lead = l.md.replace(/^#{1,6}\s/, '').match(/^((?:\s*>\s?)*\s*(?:[-*+]\s(?:\[[ x]\]\s)?|\d+\.\s)?)/)?.[1] ?? '';
    const indent = (lead.match(/^\s*/)?.[0].length ?? 0) * 8 + (lead.includes('>') ? 16 : 0);
    const marker = lead.trim().replace(/^>\s?/, '').replace(/^[-*+]\s\[ \]/, '☐').replace(/^[-*+]\s\[x\]/, '☑').replace(/^[-*+]$/, '•');
    const charW = size * 0.53;
    const lh = size * 1.7;
    const tx = x0 + indent + (marker ? 22 : 0);
    if (marker) parts.push(`<text x="${x0 + indent + 4}" y="${top + size + 5}" font-family="${FONT}" font-size="${size}" fill="#37352f">${esc(marker)}</text>`);
    if (lead.includes('>')) parts.push(`<rect x="${x0 + indent - 14}" y="${top + 4}" width="3" height="${p.height - 8}" fill="#37352f"/>`);

    // Lay the words out ourselves (fixed width per character) so we know where marked words land.
    const text = plainText(n);
    const perLine = Math.max(8, Math.floor((PAPER.column - (tx - x0) - 8) / charW));
    const rows: { start: number; text: string }[] = [];
    let i0 = 0;
    for (const para of text.split('\n')) {
      let start = 0;
      while (start < para.length || (start === 0 && !para.length)) {
        let end = Math.min(para.length, start + perLine);
        if (end < para.length) { const sp = para.lastIndexOf(' ', end); if (sp > start) end = sp + 1; }
        rows.push({ start: i0 + start, text: para.slice(start, end) });
        if (!para.length) break;
        start = end;
      }
      i0 += para.length + 1;
    }
    rows.forEach((r, k) => {
      const t = r.text.replace(/\s+$/, '');
      if (!t) return;
      parts.push(`<text x="${tx}" y="${top + size + 5 + k * lh}" font-family="${FONT}" font-size="${size}" font-weight="${level ? 700 : 400}" fill="#37352f" textLength="${(t.length * charW).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(t)}</text>`);
    });
    // Where each text anchor's first word sits in this picture.
    let offset = 0;
    const visit = (c: DocNode) => {
      if (c.type === 'text') {
        for (const m of c.marks ?? []) {
          if (m.type !== 'inkAnchor' || !m.attrs?.id || markPos.has(m.attrs.id)) continue;
          const row = Math.max(0, rows.findIndex((r, k) => offset >= r.start && (k === rows.length - 1 || offset < rows[k + 1].start)));
          markPos.set(m.attrs.id, { x: tx + (offset - rows[row].start) * charW, y: top + 5 + row * lh + (lh - size * 1.2) / 2 - 2 });
        }
        offset += (c.text ?? '').length;
      } else if (c.type === 'hardBreak') offset += 1;
      else c.content?.forEach(visit);
    };
    n.content?.forEach(visit);
  }

  // Marks pinned to words are drawn on those words as laid out here, not where the browser put them.
  const all = toMap(page.elements);
  const els = page.elements.filter((e) => !e.detached).map((el) => {
    const a = el.anchor;
    const at = a?.markId ? markPos.get(a.markId) : undefined;
    const pin = pinPoint(el, all);
    if (!at || a?.mdx === undefined || a.mdy === undefined) {
      const block = a?.blockId ? pos.get(a.blockId) : undefined;
      return block ? translated(el, 0, block.top + a!.dy - pin.y) : el;
    }
    return translated(el, at.x + a.mdx - pin.x, at.y + a.mdy - pin.y);
  });
  const map = toMap(els);
  const ink = [...els.filter((e) => e.layer !== 'note'), ...els.filter((e) => e.layer === 'note')].map((el) => renderElementSvg(el, map)).join('');
  const inkBox = contentBounds(els);
  const height = Math.max(bottom, inkBox ? inkBox.y + inkBox.h : 0) + 80;
  const width = PAPER.width;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#ffffff"/>` +
    `<line x1="${PAPER.margin - 24}" x2="${PAPER.margin - 24}" y1="0" y2="${height}" stroke="#f1efe9"/>` +
    `<line x1="${PAPER.margin + PAPER.column + 24}" x2="${PAPER.margin + PAPER.column + 24}" y1="0" y2="${height}" stroke="#f1efe9"/>` +
    parts.join('') + ink + '</svg>';
  return { svg, width, height };
}
