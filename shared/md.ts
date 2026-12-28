// Markdown in and out. Files on disk are the user's, so every top-level block remembers its exact
// source: blocks nobody edited are written back byte for byte, and anything this editor can't
// represent (tables, HTML, front matter...) becomes a "raw" block that keeps its source.
import { Lexer, type Token, type Tokens } from 'marked';
import { inlineMd, plainText } from './doc';
import type { DocNode, SourceBlock } from './types';

type Marks = NonNullable<DocNode['marks']>;

const lex = (md: string) => new Lexer({ gfm: true, breaks: false } as never).lex(md);

// ---- Markdown -> document -------------------------------------------------------------------

function inlineNodes(tokens: Token[] = [], marks: Marks = []): DocNode[] {
  const out: DocNode[] = [];
  const push = (text: string, extra?: Marks[number]) => {
    if (!text) return;
    const ms = extra ? [...marks, extra] : marks;
    const last = out.at(-1);
    if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(ms)) last.text += text;
    else out.push(ms.length ? { type: 'text', text, marks: ms } : { type: 'text', text });
  };
  const literal = (raw: string) => push(raw.replace(/\n/g, ' '));
  for (const t of tokens as Tokens.Generic[]) {
    switch (t.type) {
      case 'text': if (t.tokens?.length) out.push(...inlineNodes(t.tokens, marks)); else literal(t.raw); break;
      case 'strong': out.push(...inlineNodes(t.tokens, [...marks, { type: 'bold' }])); break;
      case 'em': out.push(...inlineNodes(t.tokens, [...marks, { type: 'italic' }])); break;
      case 'del': out.push(...inlineNodes(t.tokens, [...marks, { type: 'strike' }])); break;
      case 'codespan': push(t.text, { type: 'code' }); break;
      case 'br': out.push({ type: 'hardBreak' }); break;
      case 'link': {
        const simple = t.raw.startsWith('[') && t.raw.includes('](') && !t.title && !(t.tokens ?? []).some((x: Token) => x.type === 'image');
        if (simple) out.push(...inlineNodes(t.tokens, [...marks, { type: 'link', attrs: { href: t.href } }]));
        else literal(t.raw);
        break;
      }
      // Escapes, inline HTML, images, bare URLs: keep exactly what was written.
      default: if (t.type !== 'checkbox') literal(t.raw);
    }
  }
  return out;
}

const para = (content: DocNode[]): DocNode => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' });
const raw = (source: string): DocNode => ({ type: 'rawBlock', attrs: { source: source.replace(/\n+$/, '') } });

function blocksFrom(tokens: Token[], sketches: boolean): DocNode[] {
  const out: DocNode[] = [];
  for (const t of tokens as Tokens.Generic[]) {
    switch (t.type) {
      case 'space': case 'checkbox': break;
      case 'heading': out.push({ type: 'heading', attrs: { level: t.depth }, content: inlineNodes(t.tokens) }); break;
      case 'paragraph': case 'text':
        if (t.tokens?.length === 1 && t.tokens[0].type === 'image') out.push(raw(t.raw));
        else out.push(para(inlineNodes(t.tokens ?? [t])));
        break;
      case 'code':
        if (t.lang === 'mermaid') out.push({ type: 'mermaid', attrs: { source: t.text } });
        else if (sketches && t.lang === 'sketch') out.push({ type: 'sketch', attrs: { height: Number(t.text.trim()) || 320 } });
        else out.push({ type: 'codeBlock', attrs: { language: t.lang || null }, ...(t.text ? { content: [{ type: 'text', text: t.text }] } : {}) });
        break;
      case 'hr': out.push({ type: 'horizontalRule' }); break;
      case 'blockquote': { const c = blocksFrom(t.tokens ?? [], sketches); out.push({ type: 'blockquote', content: c.length ? c : [para([])] }); break; }
      case 'list': {
        const items = t.items as Tokens.ListItem[];
        const tasks = items.every((i) => i.task);
        const content = items.map((i): DocNode => {
          const c = blocksFrom(i.tokens, sketches);
          if (c[0]?.type !== 'paragraph') c.unshift(para([]));
          if (i.task && !tasks) c[0] = para([{ type: 'text', text: `[${i.checked ? 'x' : ' '}] ` }, ...(c[0].content ?? [])]);
          return tasks ? { type: 'taskItem', attrs: { checked: !!i.checked }, content: c } : { type: 'listItem', content: c };
        });
        out.push(tasks ? { type: 'taskList', content } : t.ordered ? { type: 'orderedList', attrs: { start: Number(t.start) || 1 }, content } : { type: 'bulletList', content });
        break;
      }
      default: out.push(raw(t.raw));
    }
  }
  return out;
}

/** Markdown written by an agent, as blocks. A ```sketch fence makes an empty sketch area. */
export const markdownToDoc = (md: string): DocNode[] => blocksFrom(lex(md.replace(/\r\n/g, '\n')), true);

// ---- Document -> markdown -------------------------------------------------------------------

interface ListStyle { bullet: string; loose: boolean; delim: string }

/** How a list was written, so editing one item doesn't restyle the rest. */
function listStyle(src?: string): ListStyle {
  return {
    bullet: src?.match(/^\s*([-*+])\s/m)?.[1] ?? '-',
    loose: !!src && /\n[ \t]*\n[ \t]*([-*+]|\d+[.)])\s/.test(src),
    delim: src?.match(/^\s*\d+([.)])\s/m)?.[1] ?? '.',
  };
}

export function blockMd(n: DocNode, style: ListStyle = listStyle()): string {
  switch (n.type) {
    case 'heading': return `${'#'.repeat(n.attrs?.level ?? 1)} ${inlineMd(n.content)}`;
    case 'codeBlock': case 'mermaid': {
      const body = n.type === 'mermaid' ? n.attrs?.source ?? '' : plainText(n);
      const fence = '`'.repeat(Math.max(3, ...[...body.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
      return `${fence}${n.type === 'mermaid' ? 'mermaid' : n.attrs?.language ?? ''}\n${body}\n${fence}`;
    }
    case 'horizontalRule': return '---';
    case 'rawBlock': return n.attrs?.source ?? '';
    case 'sketch': return '';
    case 'blockquote': return (n.content ?? []).map((c) => blockMd(c, style)).join('\n\n').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
    case 'bulletList': case 'orderedList': case 'taskList':
      return (n.content ?? []).map((item, k) => {
        const lead = n.type === 'orderedList' ? `${(n.attrs?.start ?? 1) + k}${style.delim} ` : `${style.bullet} `;
        const box = n.type === 'taskList' ? `[${item.attrs?.checked ? 'x' : ' '}] ` : '';
        const kids = item.content ?? [];
        const body = kids.map((c, i) => (i ? (/List$/.test(c.type) && !style.loose ? '\n' : '\n\n') : '') + blockMd(c, style)).join('');
        return body.split('\n').map((l, i) => (i ? (l ? ' '.repeat(lead.length) + l : '') : lead + box + l)).join('\n');
      }).join(style.loose ? '\n\n' : '\n');
    default: return n.content ? inlineMd(n.content) : '';
  }
}

export const docToMarkdown = (doc: DocNode) => (doc.content ?? []).map((n) => blockMd(n)).filter((s) => s.trim()).join('\n\n') + '\n';

// ---- Files ----------------------------------------------------------------------------------

/** Ignores differences in style that don't change meaning (wrapping, bullets, numbering, * vs _). */
const norm = (s: string) => s.split('\n').map((l) => l
  .replace(/^[\s>]*/, '').replace(/^\d+[.)]\s/, '1. ').replace(/^[*+]\s/, '- ').replace(/\[X\]/, '[x]').replace(/\\?\s*$/, ''))
  .join('').replace(/\s+/g, '').replace(/_/g, '*');

export interface Segment { src: string; gap: string; node: DocNode }

/** Splits a file into top-level blocks with their exact source. lead + every src + gap = the file. */
export function parseFile(text: string): { lead: string; segments: Segment[] } {
  const segments: Segment[] = [];
  let lead = '';
  const front = text.match(/^---\n(?:[\s\S]*?\n)?---[ \t]*(?=\n|$)/)?.[0];
  if (front && /^[\w-]+\s*:/m.test(front)) {
    segments.push({ src: front, gap: '', node: raw(front) });
    text = text.slice(front.length);
  }
  for (const t of lex(text)) {
    const [, src, gap] = t.raw.match(/^([\s\S]*?)(\n*)$/)!;
    if (t.type === 'space' || !src.trim()) {
      if (segments.length) segments.at(-1)!.gap += t.raw; else lead += t.raw;
      continue;
    }
    const nodes = blocksFrom([t], false);
    const safe = nodes.length === 1 && (['heading', 'code', 'hr'].includes(t.type) || norm(blockMd(nodes[0])) === norm(src));
    segments.push({ src, gap, node: safe ? nodes[0] : raw(src) });
  }
  return { lead, segments };
}

export const sourceText = (f: { lead: string; blocks: SourceBlock[] }) => f.lead + f.blocks.map((b) => b.src + b.gap).join('');

/** Writes the document back over the source it came from, changing only blocks that were edited. */
export function composeFile(file: { lead: string; blocks: SourceBlock[] }, doc: DocNode): { text: string; blocks: SourceBlock[] } {
  const old = new Map(file.blocks.map((b, i) => [b.bid, { ...b, next: file.blocks[i + 1] }]));
  const nodes = (doc.content ?? []).filter((n) => blockMd(n).trim());
  const end = file.blocks.at(-1)?.gap ?? '\n';
  const blocks = nodes.map((n, i): SourceBlock => {
    const bid = n.attrs?.bid as string;
    const o = old.get(bid);
    const sig = blockMd(n);
    const next = nodes[i + 1];
    let gap = o?.gap ?? '\n\n';
    if (!next) gap = end;
    // A single newline only separates blocks in the pairings it was written for.
    else if (!o?.next || o.next.bid !== next.attrs?.bid || o.next.type !== next.type || o.type !== n.type) gap = /\n[ \t]*\n/.test(gap) ? gap : '\n\n';
    return { bid, type: n.type, sig, gap, src: o && o.sig === sig ? o.src : blockMd(n, listStyle(o?.src)) };
  });
  return { text: sourceText({ lead: file.lead, blocks }), blocks };
}
