// The Notion-style text of a page: blocks, markdown shortcuts and a "/" menu.
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { Code } from '@tiptap/extension-code';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  CheckSquare, Code2, Heading1, Heading2, Heading3, List, ListOrdered, Minus, PenTool, Quote, Type, Workflow,
} from 'lucide-react';
import { useEffect, useRef, useState, type ComponentType, type MutableRefObject } from 'react';
import { emptyDoc } from '../../shared/doc';
import { MERMAID_TEMPLATE } from '../factory';
import { commit, getState, queueDoc, setState, toggleLayer, useStore } from '../store';
import { toMap } from '../../shared/geometry';
import { cursorAfter, rowOf } from './room';
import { BlockIds, InkAnchor, Mermaid, RawBlock, Sketch } from './extensions';

interface SlashItem { title: string; hint: string; icon: ComponentType<{ size?: number }>; keys: string; run: (e: Editor) => void }

const SLASH: SlashItem[] = [
  { title: 'Text', hint: 'Plain paragraph', icon: Type, keys: 'text paragraph p', run: (e) => e.chain().setParagraph().run() },
  { title: 'Heading 1', hint: 'Big section title', icon: Heading1, keys: 'h1 heading title', run: (e) => e.chain().setHeading({ level: 1 }).run() },
  { title: 'Heading 2', hint: 'Medium heading', icon: Heading2, keys: 'h2 heading subtitle', run: (e) => e.chain().setHeading({ level: 2 }).run() },
  { title: 'Heading 3', hint: 'Small heading', icon: Heading3, keys: 'h3 heading', run: (e) => e.chain().setHeading({ level: 3 }).run() },
  { title: 'Bulleted list', hint: 'A simple list', icon: List, keys: 'bullet list ul', run: (e) => e.chain().toggleBulletList().run() },
  { title: 'Numbered list', hint: 'Steps in order', icon: ListOrdered, keys: 'numbered ordered list ol steps', run: (e) => e.chain().toggleOrderedList().run() },
  { title: 'To-do list', hint: 'Track tasks', icon: CheckSquare, keys: 'todo task checkbox', run: (e) => e.chain().toggleTaskList().run() },
  { title: 'Quote', hint: 'Call something out', icon: Quote, keys: 'quote blockquote', run: (e) => e.chain().toggleBlockquote().run() },
  { title: 'Code', hint: 'Code block', icon: Code2, keys: 'code snippet', run: (e) => e.chain().toggleCodeBlock().run() },
  { title: 'Divider', hint: 'Horizontal line', icon: Minus, keys: 'divider hr line', run: (e) => e.chain().setHorizontalRule().run() },
  { title: 'Sketch area', hint: 'Room to draw a diagram', icon: PenTool, keys: 'sketch draw diagram canvas whiteboard', run: (e) => e.chain().insertContent([{ type: 'sketch', attrs: { height: 340 } }, { type: 'paragraph' }]).run() },
  { title: 'Mermaid diagram', hint: 'Diagram from text', icon: Workflow, keys: 'mermaid flowchart sequence diagram', run: (e) => e.chain().insertContent([{ type: 'mermaid', attrs: { source: MERMAID_TEMPLATE } }, { type: 'paragraph' }]).run() },
];

/** Drawings can't be written on: typing with one selected goes under it, and Backspace won't pull text onto it. */
function drawingKeys(ed: Editor, e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const { selection: sel, doc } = ed.state;
  const node = (sel as { node?: typeof doc }).node;
  if (node?.type.name === 'sketch') {
    const bid = node.attrs.bid as string;
    if (e.key === 'Enter' || e.key.length === 1) {
      cursorAfter(ed, bid);
      if (e.key.length === 1) ed.view.dispatch(ed.state.tr.insertText(e.key));
      return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const els = getState().elements, map = toMap(els);
      const ink = els.filter((x) => rowOf(x, map) === bid);
      cursorAfter(ed, bid);
      // An automatic row closes once its ink is gone; a sketch area is removed here.
      ed.state.doc.forEach((n, pos) => { if (n.attrs.bid === bid && !n.attrs.auto) ed.view.dispatch(ed.state.tr.delete(pos, pos + n.nodeSize)); });
      if (ink.length) commit(ink.map((x) => ({ op: 'delete', id: x.id })));
      return true;
    }
    return false;
  }
  if (e.key === 'Backspace' && sel.empty && sel.$from.parentOffset === 0 && sel.$from.depth === 1) {
    const at = sel.$from.before(1);
    if (doc.resolve(at).nodeBefore?.type.name !== 'sketch' || sel.$from.parent.type.name !== 'paragraph') return false;
    // On an empty line, go back to the text above the drawing; otherwise stay put.
    if (sel.$from.parent.content.size === 0) {
      const above = at - doc.resolve(at).nodeBefore!.nodeSize;
      const tr = ed.state.tr;
      if (sel.$from.after(1) < doc.content.size) tr.delete(at, sel.$from.after(1));
      if (above > 0) ed.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(above), -1)).scrollIntoView());
    }
    return true;
  }
  return false;
}

interface Slash { from: number; query: string; index: number; x: number; y: number }

export function DocEditor({ editorRef, paperRef, onChange }: {
  editorRef: MutableRefObject<Editor | null>;
  paperRef: MutableRefObject<HTMLDivElement | null>;
  onChange: (local: boolean) => void;
}) {
  const pageId = useStore((s) => s.pageId);
  const docRemote = useStore((s) => s.docRemote);
  const [slash, setSlash] = useState<Slash | null>(null);
  const slashRef = useRef<Slash | null>(null);
  slashRef.current = slash;

  const items = slash ? SLASH.filter((i) => !slash.query || `${i.title} ${i.keys}`.toLowerCase().includes(slash.query.toLowerCase())) : [];
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const choose = (e: Editor, item: SlashItem | undefined) => {
    const s = slashRef.current;
    setSlash(null);
    if (!item || !s) return;
    e.chain().focus().deleteRange({ from: s.from, to: e.state.selection.from }).run();
    item.run(e);
    e.commands.focus();
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ code: false, heading: { levels: [1, 2, 3, 4, 5, 6] }, link: { openOnClick: false }, dropcursor: { color: '#6366f1', width: 2 } }),
      // By default inline code refuses every other mark, including the anchors that pin ink to words.
      Code.extend({ excludes: '' }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: ({ node, editor: ed }) => node.type.name === 'heading' ? `Heading ${node.attrs.level}` : ed.state.doc.childCount <= 1 ? "Start writing, or type '/' for blocks. Press P to draw on the page." : "Type '/' for blocks",
      }),
      BlockIds,
      InkAnchor,
      Sketch,
      Mermaid,
      RawBlock,
    ],
    content: getState().doc ?? emptyDoc(),
    editorProps: {
      attributes: { class: 'doc-body', spellcheck: 'true' },
      handleKeyDown: (_view, event) => {
        const s = slashRef.current;
        // Esc leaves the text so single-key drawing tools (P, H, E...) work.
        if (!s && event.key === 'Escape') { (_view.dom as HTMLElement).blur(); return true; }
        // With a pen picked up, Tab switches between drawing and annotating (in a list it still indents).
        if (!s && event.key === 'Tab' && getState().tool !== 'select' && _view.state.selection.$from.depth === 1) { toggleLayer(); return true; }
        if (!s) return editorRef.current ? drawingKeys(editorRef.current, event) : false;
        const list = itemsRef.current;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const d = event.key === 'ArrowDown' ? 1 : -1;
          setSlash({ ...s, index: (s.index + d + list.length) % Math.max(list.length, 1) });
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          if (!list.length) { setSlash(null); return false; }
          choose(editorRef.current!, list[s.index] ?? list[0]);
          return true;
        }
        if (event.key === 'Escape') { setSlash(null); return true; }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const doc = ed.getJSON();
      setState({ doc });
      const id = getState().pageId;
      if (id) queueDoc(id, doc);
      onChange(true);
    },
    onSelectionUpdate: ({ editor: ed }) => updateSlash(ed),
    onTransaction: ({ editor: ed, transaction }) => { if (transaction.docChanged) updateSlash(ed); },
  }, [pageId]);

  function updateSlash(ed: Editor) {
    const { $from, empty } = ed.state.selection;
    if (!empty || $from.parent.type.name !== 'paragraph') return slashRef.current && setSlash(null);
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
    const m = before.match(/(?:^|\s)\/([\w ]{0,24})$/);
    if (!m) return slashRef.current && setSlash(null);
    const from = $from.pos - m[1].length - 1;
    const c = ed.view.coordsAtPos(from);
    const paper = paperRef.current!.getBoundingClientRect();
    const prev = slashRef.current;
    setSlash({ from, query: m[1], index: prev && prev.from === from ? Math.min(prev.index, 20) : 0, x: c.left - paper.left, y: c.bottom - paper.top + 6 });
  }

  useEffect(() => { editorRef.current = editor; }, [editor]);

  // Text replaced by another tab or by the agent.
  useEffect(() => {
    const doc = getState().doc;
    if (!editor || !doc) return;
    if (JSON.stringify(editor.getJSON()) === JSON.stringify(doc)) return;
    // Keep the cursor in the paragraph it was in, wherever that paragraph is now.
    const { $from } = editor.state.selection;
    const bid = $from.parent.attrs.bid as string | undefined, offset = $from.parentOffset;
    editor.commands.setContent(doc, { emitUpdate: false });
    editor.state.doc.descendants((node, pos) => {
      if (!bid || node.attrs.bid !== bid) return true;
      if (node.isTextblock) editor.commands.setTextSelection(pos + 1 + Math.min(offset, node.content.size));
      return false;
    });
    onChange(false);
  }, [docRemote, editor]);

  return (
    <>
      <EditorContent editor={editor} />
      {slash && items.length > 0 && (
        <div className="slash-menu no-canvas" style={{ left: slash.x, top: slash.y }} onPointerDown={(e) => e.preventDefault()}>
          <div className="slash-head">Blocks</div>
          {items.map((it, i) => (
            <button key={it.title} className={`slash-item${i === slash.index ? ' on' : ''}`} onMouseEnter={() => setSlash({ ...slash, index: i })} onClick={() => choose(editor!, it)}>
              <span className="slash-icon"><it.icon size={16} /></span>
              <span><b>{it.title}</b><small>{it.hint}</small></span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
