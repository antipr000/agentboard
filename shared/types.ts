// The board's data model, shared by the browser app, the local server and the MCP server.

export type Author = 'user' | 'agent';

export type ShapeType = 'rect' | 'ellipse' | 'diamond' | 'text' | 'sticky' | 'frame';
export type ElementType = ShapeType | 'path' | 'connector' | 'markdown' | 'mermaid' | 'component';

export type Dash = 'solid' | 'dashed' | 'dotted';

export interface Style {
  stroke: string;
  fill: string; // 'none' for transparent
  strokeWidth: number;
  dash: Dash;
  fontSize: number;
  textColor: string;
  align: 'left' | 'center';
  bold?: boolean;
  opacity?: number; // highlighter strokes are translucent
}

/**
 * Where a mark on a document page is pinned. Everything on a page follows the text it is
 * attached to: a paragraph (blockId: the mark keeps its x and sits `dy` below the block's top)
 * or a span of words (markId: the mark sits at (mdx, mdy) from the first word).
 */
export interface Anchor {
  blockId?: string;
  dy: number;
  markId?: string;
  mdx?: number;
  mdy?: number;
}

export type Layer = 'draw' | 'note';

interface Base {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  w: number;
  h: number;
  style: Style;
  label?: string;
  author: Author;
  updatedAt: number;
  anchor?: Anchor;
  /**
   * Document pages. draw: part of the page, in a row of its own that text never shares.
   * note: an annotation on top of the text and drawings. Missing on marks made before there were layers.
   */
  layer?: Layer;
  /** The text this mark was on is gone from the file. It is kept aside, not drawn, until it's put back. */
  detached?: { text: string };
}

export interface ShapeEl extends Base {
  type: ShapeType;
}

/** Freehand stroke. Points are relative to (x, y); the third value is pressure. */
export interface PathEl extends Base {
  type: 'path';
  points: [number, number, number][];
}

/** A connector end is either a free point or attached to another element. */
export interface Endpoint {
  x: number;
  y: number;
  elementId?: string;
}

export type Routing = 'straight' | 'elbow' | 'curved';
export type ArrowHead = 'none' | 'arrow';

/** Connectors ignore x/y/w/h: their geometry comes from their two ends. */
export interface ConnectorEl extends Base {
  type: 'connector';
  start: Endpoint;
  end: Endpoint;
  routing: Routing;
  startArrow: ArrowHead;
  endArrow: ArrowHead;
}

export interface MarkdownEl extends Base {
  type: 'markdown';
  content: string;
}

export interface MermaidEl extends Base {
  type: 'mermaid';
  source: string;
}

export interface ComponentEl extends Base {
  type: 'component';
  kind: string;
}

export type El = ShapeEl | PathEl | ConnectorEl | MarkdownEl | MermaidEl | ComponentEl;

/** Board: an infinite canvas. Doc: a page of text you can write and draw on, like a textbook page. */
export type PageKind = 'board' | 'doc';

/** Rich text, as ProseMirror / TipTap JSON. Blocks carry a stable id in attrs.bid. */
export interface DocNode {
  type: string;
  attrs?: Record<string, any>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> }[];
}

/** Where each block sat on the page the last time a browser laid it out. */
export interface PageLayout {
  width: number;
  blocks: { id: string; top: number; height: number }[];
}

/** The paper: a fixed-width column of text with a margin either side, so ink never re-wraps away. */
export const PAPER = { width: 1080, column: 720, margin: 180, top: 56 } as const;

/** One top-level block of a markdown file: its exact source, and what it serialized to when read. */
export interface SourceBlock { bid: string; type: string; sig: string; src: string; gap: string }

export interface FileRef { path: string; missing?: boolean }

/** A page that is a markdown file on disk. The file holds the text; ink is saved beside it. */
export interface FileState extends FileRef { lead: string; blocks: SourceBlock[]; eol: string; bom: boolean }

export interface PageMeta {
  file?: FileRef;
  kind: PageKind;
  id: string;
  title: string;
  icon: string;
  order: number;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface Page extends PageMeta {
  elements: El[];
  doc?: DocNode;
  /** Goes up each time the text is replaced, so edits made against an older copy can be merged. */
  docRev?: number;
  layout?: PageLayout;
  file?: FileState;
}

export type Op =
  | { op: 'upsert'; element: El }
  | { op: 'delete'; id: string }
  | { op: 'front'; ids: string[] }
  | { op: 'back'; ids: string[] };

export interface Handoff {
  pageId: string;
  note: string;
  at: number;
}

// Messages over the websocket.
export type ServerMsg =
  | { type: 'ops'; pageId: string; ops: Op[]; version: number; author: Author; clientId?: string }
  | { type: 'pages'; pages: PageMeta[] }
  | { type: 'page-deleted'; pageId: string }
  | { type: 'agent-status'; waiting: boolean; waitingPageId?: string; lastActivity?: number; lastMessage?: string }
  | { type: 'agent-activity'; pageId: string; ids: string[]; message: string }
  | { type: 'notice'; pageId: string; text: string }
  | { type: 'doc'; pageId: string; doc: DocNode; rev: number; author: Author; clientId?: string };

export type ClientMsg =
  | { type: 'ops'; pageId: string; ops: Op[]; clientId: string }
  | { type: 'doc'; pageId: string; doc: DocNode; seen: number; clientId: string }
  | { type: 'layout'; pageId: string; layout: PageLayout; clientId: string };

export const DEFAULT_STYLE: Style = {
  stroke: '#1f2937',
  fill: '#ffffff',
  strokeWidth: 2,
  dash: 'solid',
  fontSize: 16,
  textColor: '#1f2937',
  align: 'center',
};

export const DEFAULT_PORT = 7420;
