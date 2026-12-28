// Editor extensions: stable block ids, text anchors for ink, drawings, mermaid and raw markdown.
import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { BLOCK_TYPES, newBid } from '../../shared/doc';
import { MarkdownView, MermaidView } from '../canvas/blocks';

const BLOCKS = new Set(BLOCK_TYPES);

/** Every block gets a stable id (data-bid) so ink can pin to it. Duplicates from splitting are renamed. */
export const BlockIds = Extension.create({
  name: 'blockIds',
  addGlobalAttributes() {
    return [{
      types: BLOCK_TYPES,
      attributes: {
        bid: {
          default: null,
          keepOnSplit: false,
          parseHTML: (el) => el.getAttribute('data-bid'),
          renderHTML: (attrs) => (attrs.bid ? { 'data-bid': attrs.bid } : {}),
        },
      },
    }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction: (trs, _old, state) => {
        if (!trs.some((t) => t.docChanged)) return null;
        const seen = new Set<string>();
        const tr = state.tr;
        let changed = false;
        state.doc.descendants((node, pos) => {
          if (!BLOCKS.has(node.type.name)) return true;
          const bid = node.attrs.bid as string | null;
          if (!bid || seen.has(bid)) {
            const fresh = newBid();
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, bid: fresh });
            seen.add(fresh);
            changed = true;
          } else seen.add(bid);
          return true;
        });
        if (!changed) return null;
        tr.setMeta('addToHistory', false);
        return tr;
      },
    })];
  },
});

/** Invisible span around words that a pen mark is attached to. Agent highlights use tone "agent". */
export const InkAnchor = Mark.create({
  name: 'inkAnchor',
  inclusive: false,
  excludes: '',
  spanning: true,
  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-ink'), renderHTML: (a) => ({ 'data-ink': a.id }) },
      tone: { default: null, parseHTML: (el) => el.getAttribute('data-tone'), renderHTML: (a) => (a.tone ? { 'data-tone': a.tone } : {}) },
    };
  },
  parseHTML() { return [{ tag: 'span[data-ink]' }]; },
  renderHTML({ HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes, { class: 'ink-anchor' }), 0]; },
});

// ---- Sketch area -----------------------------------------------------------------------------

/**
 * Room for a drawing. An `auto` row is made for you when you draw in empty space, and is sized to
 * what's in it. Plain DOM rather than React, so its height is right as soon as it's inserted.
 */
export const Sketch = Node.create({
  name: 'sketch',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      height: { default: 320, parseHTML: (el) => Number(el.getAttribute('data-height')) || 320, renderHTML: (a) => ({ 'data-height': a.height }) },
      auto: { default: false, parseHTML: (el) => el.hasAttribute('data-auto'), renderHTML: (a) => (a.auto ? { 'data-auto': '' } : {}) },
    };
  },
  parseHTML() { return [{ tag: 'div[data-sketch]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-sketch': '' })]; },
  addNodeView() {
    return ({ node: initial, editor, getPos }) => {
      let node = initial;
      const dom = document.createElement('div');
      dom.contentEditable = 'false';
      const handle = document.createElement('div');
      handle.className = 'sketch-resize';
      handle.title = 'Drag to resize';
      const hint = document.createElement('div');
      hint.className = 'sketch-hint';
      hint.textContent = 'Sketch area · draw here with the pen, shapes or components';
      dom.append(hint, handle);
      const paint = () => {
        dom.className = `sketch-block${node.attrs.auto ? ' auto' : ''}`;
        dom.style.height = `${node.attrs.height}px`;
        if (node.attrs.bid) dom.dataset.bid = node.attrs.bid;
      };
      paint();
      let drag: { y: number; h: number } | null = null;
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handle.setPointerCapture(e.pointerId);
        drag = { y: e.clientY, h: node.attrs.height };
      });
      handle.addEventListener('pointermove', (e) => {
        const pos = getPos();
        if (!drag || pos === undefined) return;
        editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'height', Math.max(120, Math.round(drag.h + e.clientY - drag.y))));
      });
      handle.addEventListener('pointerup', () => { drag = null; });
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          node = next;
          paint();
          return true;
        },
        ignoreMutation: () => true,
        stopEvent: (e) => handle.contains(e.target as globalThis.Node),
      };
    };
  },
});

// ---- Mermaid ---------------------------------------------------------------------------------

function MermaidNodeView({ node, updateAttributes, selected }: ReactNodeViewProps) {
  const source = node.attrs.source as string;
  const [editing, setEditing] = useState(!source);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) ref.current?.focus(); }, [editing]);
  return (
    <NodeViewWrapper data-bid={node.attrs.bid} className={`mermaid-block${selected ? ' selected' : ''}`} contentEditable={false}>
      <div className="block-label">Mermaid <span>{editing ? '⌘↵ to finish' : 'double-click to edit'}</span></div>
      {editing ? (
        <textarea
          ref={ref}
          className="mermaid-source"
          defaultValue={source}
          spellCheck={false}
          rows={Math.max(4, source.split('\n').length + 1)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) (e.target as HTMLTextAreaElement).blur();
          }}
          onBlur={(e) => { updateAttributes({ source: e.target.value }); setEditing(false); }}
        />
      ) : (
        <div onDoubleClick={() => setEditing(true)} className="mermaid-render">
          {source.trim() ? <MermaidView source={source} /> : <div className="mmd-status">Empty diagram</div>}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const Mermaid = Node.create({
  name: 'mermaid',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { source: { default: '', parseHTML: (el) => el.getAttribute('data-source') ?? '', renderHTML: (a) => ({ 'data-source': a.source }) } };
  },
  parseHTML() { return [{ tag: 'div[data-mermaid]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-mermaid': '' })]; },
  addNodeView() { return ReactNodeViewRenderer(MermaidNodeView); },
});

// ---- Raw markdown --------------------------------------------------------------------------------

function RawView({ node, updateAttributes, selected }: ReactNodeViewProps) {
  const source = node.attrs.source as string;
  const [editing, setEditing] = useState(false);
  // Front matter and comments render to nothing, so show them as they are.
  const asText = /^---\n/.test(source) || /^\s*<!--/.test(source) || /^\[[^\]]+\]:/.test(source);
  return (
    <NodeViewWrapper data-bid={node.attrs.bid} className={`raw-block${selected ? ' selected' : ''}`} contentEditable={false}>
      {editing ? (
        <textarea
          autoFocus
          className="mermaid-source"
          defaultValue={source}
          spellCheck={false}
          rows={source.split('\n').length + 1}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) (e.target as HTMLTextAreaElement).blur();
          }}
          onBlur={(e) => { setEditing(false); if (e.target.value !== source) updateAttributes({ source: e.target.value }); }}
        />
      ) : (
        <div onDoubleClick={() => setEditing(true)} title="Double-click to edit the markdown">
          {asText ? <pre className="raw-text">{source}</pre> : <MarkdownView content={source} />}
        </div>
      )}
    </NodeViewWrapper>
  );
}

/** Markdown the editor has no blocks for (tables, HTML, front matter): shown rendered, kept as written. */
export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { source: { default: '', parseHTML: (el) => el.getAttribute('data-source') ?? '', renderHTML: (a) => ({ 'data-source': a.source }) } };
  },
  parseHTML() { return [{ tag: 'div[data-raw]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-raw': '' })]; },
  addNodeView() { return ReactNodeViewRenderer(RawView); },
});
