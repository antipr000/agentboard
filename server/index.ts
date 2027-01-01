// Local board server: stores pages on disk, syncs browsers over a websocket, and gives
// agents (through the MCP server) an HTTP API to read and draw on the board.
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nanoid } from 'nanoid';
import { WebSocketServer, type WebSocket } from 'ws';
import { describePage } from '../shared/analyze';
import { deleteBlock, docLines, emptyDoc, ensureIds, findBlock, insertBlocks, markQuote, newBid, replaceBlock, updateBlockAttrs } from '../shared/doc';
import { describeDoc, positions, renderDocSvg } from '../shared/docRender';
import { contentBounds, translated } from '../shared/geometry';
import { composeFile, markdownToDoc, parseFile, sourceText } from '../shared/md';
import { mergeDocs, mergeFile, reattach } from '../shared/merge';
import { buildDraw, buildUpdates, freeSpotNear, type DrawItem, type UpdateItem } from '../shared/agentSpec';
import { applyOps } from '../shared/ops';
import { renderPageSvg } from '../shared/svg';
import { listFolder, readInk, readText, resolveMarkdown, writeInk, writeText, type DiskText } from './files';
import { DEFAULT_PORT, PAPER, type Author, type ClientMsg, type DocNode, type El, type Handoff, type Op, type Page, type PageKind, type PageMeta, type ServerMsg } from '../shared/types';

const PORT = Number(process.env.AGENTBOARD_PORT || DEFAULT_PORT);
const DATA_DIR = process.env.AGENTBOARD_DIR || path.join(os.homedir(), '.agentboard');
const PAGES_DIR = path.join(DATA_DIR, 'pages');
fs.mkdirSync(PAGES_DIR, { recursive: true });

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = [path.join(here, '../dist'), path.join(here, '../../dist')].find((p) => fs.existsSync(path.join(p, 'index.html')));

// ---- Storage ----------------------------------------------------------------

const pages = new Map<string, Page>();
for (const f of fs.readdirSync(PAGES_DIR)) {
  if (!f.endsWith('.json')) continue;
  try {
    const p = JSON.parse(fs.readFileSync(path.join(PAGES_DIR, f), 'utf8')) as Page;
    p.kind ??= 'board';
    pages.set(p.id, p);
  } catch (e) {
    console.warn(`Skipping unreadable page file ${f}:`, e);
  }
}

const saveTimers = new Map<string, NodeJS.Timeout>();
function save(page: Page) {
  clearTimeout(saveTimers.get(page.id));
  saveTimers.set(page.id, setTimeout(() => saveNow(page), 250));
}

function saveNow(page: Page) {
  clearTimeout(saveTimers.get(page.id));
  saveTimers.delete(page.id);
  const out = path.join(PAGES_DIR, `${page.id}.json`);
  // A file page keeps its ink next to the file; here we only remember that it was open.
  const data = page.file ? { ...page, doc: undefined, layout: undefined, elements: [], file: { path: page.file.path } } : page;
  fs.writeFileSync(out + '.tmp', JSON.stringify(data));
  fs.renameSync(out + '.tmp', out);
  if (page.file && fs.existsSync(path.dirname(page.file.path))) {
    try { writeInk(page); } catch (e) { notice(page, `Couldn't save your marks beside the file: ${(e as Error).message}`); }
  }
}

const meta = ({ elements, doc, layout, docRev, file, ...m }: Page): PageMeta => ({ ...m, ...(file ? { file: { path: file.path, missing: file.missing } } : {}) });
const metas = () => [...pages.values()].map(meta).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);

function createPage(title = 'Untitled', icon?: string, kind: PageKind = 'doc'): Page {
  const now = Date.now();
  const order = Math.max(0, ...[...pages.values()].map((p) => p.order)) + 1;
  const page: Page = {
    id: nanoid(10), kind, title, icon: icon || (kind === 'doc' ? '📄' : '🧩'), order, createdAt: now, updatedAt: now, version: 0, elements: [],
    ...(kind === 'doc' ? { doc: emptyDoc() } : {}),
  };
  pages.set(page.id, page);
  save(page);
  broadcast({ type: 'pages', pages: metas() });
  return page;
}


// ---- Realtime ---------------------------------------------------------------

const app = express();
app.use(express.json({ limit: '25mb' }));
const server = http.createServer(app);
// Refuse requests that reached us under another host name: a website can point its own domain at
// 127.0.0.1, and the server can read markdown files.
const localHost = (host?: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host ?? '');
// Only pages served from this computer may connect, so other websites can't edit your boards.
const localOrigin = (origin?: string) => !origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ origin, req }: { origin?: string; req: http.IncomingMessage }) => localOrigin(origin) && localHost(req.headers.host) });
app.use((req, res, next) => {
  if (!localHost(req.headers.host)) return void res.status(403).json({ error: 'Unknown host' });
  // Block cross-site writes from other websites open in the browser.
  if (req.method !== 'GET' && !localOrigin(req.headers.origin)) return void res.status(403).json({ error: 'Cross-origin requests are not allowed' });
  next();
});
const clients = new Map<WebSocket, string>();

function broadcast(msg: ServerMsg, exceptClientId?: string) {
  const data = JSON.stringify(msg);
  for (const [ws, id] of clients) if (id !== exceptClientId && ws.readyState === ws.OPEN) ws.send(data);
}

const notice = (page: Page, text: string) => broadcast({ type: 'notice', pageId: page.id, text });

const pageWaiters = new Map<string, Set<() => void>>();

// Recent versions of each page's text, so an edit made against an older one can be merged.
interface Version { rev: number; doc: DocNode; by: string }
const versions = new Map<string, Version[]>();
function remember(page: Page, by: string) {
  const v = versions.get(page.id) ?? [];
  v.push({ rev: page.docRev ?? 0, doc: page.doc!, by });
  if (v.length > 40) v.shift();
  versions.set(page.id, v);
}

/** A browser sent its text. If someone else changed the page since it last looked, merge the two. */
function docFromClient(page: Page, doc: DocNode, seen: number, clientId: string) {
  const v = versions.get(page.id) ?? [];
  const missed = v.findIndex((x) => x.rev > seen && x.by !== clientId);
  const base = missed > 0 ? v.slice(0, missed).reverse().find((x) => x.rev <= seen || x.by === clientId) : undefined;
  if (!base) return setDoc(page, doc, 'user', clientId);
  setDoc(page, mergeDocs(base.doc, doc, page.doc!), 'user');
}

function setDoc(page: Page, doc: DocNode, author: Author, clientId?: string) {
  if (!versions.get(page.id)?.length && page.doc) remember(page, 'server');
  page.doc = doc;
  page.docRev = (page.docRev ?? 0) + 1;
  remember(page, clientId ?? 'server');
  if (page.file) queueWrite(page);
  page.version += 1;
  page.updatedAt = Date.now();
  save(page);
  broadcast({ type: 'doc', pageId: page.id, doc, rev: page.docRev, author, clientId }, clientId);
  for (const w of pageWaiters.get(page.id) ?? []) w();
  pageWaiters.delete(page.id);
}

function applyToPage(page: Page, ops: Op[], author: Author, clientId?: string) {
  page.elements = applyOps(page.elements, ops);
  page.version += 1;
  page.updatedAt = Date.now();
  save(page);
  broadcast({ type: 'ops', pageId: page.id, ops, version: page.version, author, clientId }, clientId);
  for (const w of pageWaiters.get(page.id) ?? []) w();
  pageWaiters.delete(page.id);
}

wss.on('connection', (ws) => {
  clients.set(ws, nanoid());
  ws.send(JSON.stringify({ type: 'pages', pages: metas() } satisfies ServerMsg));
  ws.send(JSON.stringify(agentStatus()));
  ws.on('message', (raw) => {
    let msg: ClientMsg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    clients.set(ws, msg.clientId);
    const page = pages.get(msg.pageId);
    if (!page) return;
    if (msg.type === 'ops' && Array.isArray(msg.ops)) applyToPage(page, msg.ops, 'user', msg.clientId);
    if (msg.type === 'doc' && msg.doc?.type === 'doc') docFromClient(page, msg.doc, msg.seen ?? Infinity, msg.clientId);
    if (msg.type === 'layout' && Array.isArray(msg.layout?.blocks)) { page.layout = msg.layout; save(page); }
  });
  ws.on('close', () => clients.delete(ws));
});

// ---- Markdown files --------------------------------------------------------------

const writeTimers = new Map<string, NodeJS.Timeout>();
function queueWrite(page: Page) {
  clearTimeout(writeTimers.get(page.id));
  writeTimers.set(page.id, setTimeout(() => flushFile(page), 500));
}

/** Writes edited blocks back to the file. Blocks nobody edited keep their exact source. */
function flushFile(page: Page) {
  const f = page.file;
  if (!f || !page.doc) return;
  clearTimeout(writeTimers.get(page.id));
  writeTimers.delete(page.id);
  const disk = readText(f.path);
  if (!disk) return setMissing(page, true);
  // Never write over a change we haven't seen.
  if (disk.text !== sourceText(f)) pull(page, disk);
  const next = composeFile(f, page.doc);
  if (next.text !== disk.text) {
    try { writeText(f.path, { ...disk, text: next.text }); } catch (e) { return notice(page, `Couldn't save ${path.basename(f.path)}: ${(e as Error).message}`); }
  }
  f.blocks = next.blocks;
  save(page);
}

function setMissing(page: Page, missing: boolean) {
  if (!!page.file!.missing === missing) return;
  page.file!.missing = missing;
  if (missing) notice(page, `${path.basename(page.file!.path)} was moved or deleted. Your marks are safe here; edits won't be saved until it's back.`);
  broadcast({ type: 'pages', pages: metas() });
}

/** The file changed on disk (your agent, your editor, git): bring the page and its marks up to date. */
function pull(page: Page, disk: DiskText, quiet = false) {
  const f = page.file!;
  const { lead, segments } = parseFile(disk.text);
  const before = page.doc ?? emptyDoc();
  const merged = mergeFile(f.blocks, before, segments);
  const r = reattach(before, merged.doc, page.elements);
  Object.assign(f, { lead, blocks: merged.blocks, eol: disk.eol, bom: disk.bom });
  page.layout = undefined;
  setDoc(page, ensureIds(r.doc), 'agent');
  if (r.changed.length) applyToPage(page, r.changed.map((element) => ({ op: 'upsert', element })), 'agent');
  if (quiet) return;
  const marks = [r.found && `${r.found} mark${r.found > 1 ? 's' : ''} found again`, r.lost && `${r.lost} mark${r.lost > 1 ? 's' : ''} lost ${r.lost > 1 ? 'their' : 'its'} text and moved to the side list`, merged.conflicts && `kept both versions of ${merged.conflicts} paragraph${merged.conflicts > 1 ? 's' : ''} you both edited`].filter(Boolean);
  notice(page, `${path.basename(f.path)} changed on disk${marks.length ? `: ${marks.join(', ')}` : ''}`);
}

function watchPage(page: Page) {
  fs.watchFile(page.file!.path, { interval: 400 }, () => checkDisk(page));
}

function checkDisk(page: Page) {
  if (pages.get(page.id) !== page || !page.file) return;
  const disk = readText(page.file.path);
  if (!disk) return setMissing(page, true);
  setMissing(page, false);
  if (disk.text === sourceText(page.file)) return;
  // Some programs empty a file before writing it: look again before believing it.
  if (!disk.text.trim() && page.file.blocks.length) {
    return void setTimeout(() => { const again = readText(page.file!.path); if (again && again.text !== sourceText(page.file!)) pull(page, again); }, 600);
  }
  pull(page, disk);
}

/** Loads a file page's text and ink, then catches up with anything that changed while it was closed. */
function loadFilePage(page: Page) {
  const file = page.file!.path;
  const ink = readInk(file);
  page.file = ink?.file ?? { path: file, lead: '', blocks: [], eol: '\n', bom: false };
  page.doc = ink?.doc ?? { type: 'doc', content: [] };
  page.elements = ink?.elements ?? [];
  page.layout = ink?.layout;
  const disk = readText(file);
  if (!disk) page.file.missing = true;
  else if (!ink || disk.text !== sourceText(page.file)) pull(page, disk, true);
  else Object.assign(page.file, { eol: disk.eol, bom: disk.bom });
  if (!page.doc?.content?.length) page.doc = emptyDoc();
  watchPage(page);
}

function openFile(input: string): Page {
  const file = resolveMarkdown(input);
  const open = [...pages.values()].find((p) => p.file?.path === file);
  if (open) { checkDisk(open); return open; }
  const page = createPage(path.basename(file), '📝', 'doc');
  page.file = { path: file, lead: '', blocks: [], eol: '\n', bom: false };
  loadFilePage(page);
  save(page);
  broadcast({ type: 'pages', pages: metas() });
  return page;
}

function flushAll() {
  for (const id of [...writeTimers.keys()]) { const p = pages.get(id); if (p) flushFile(p); }
  for (const id of [...saveTimers.keys()]) { const p = pages.get(id); if (p) saveNow(p); }
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { flushAll(); process.exit(0); });

// ---- Agent hand-off ------------------------------------------------------------

let lastActivity: number | undefined;
let lastMessage: string | undefined;
const handoffWaiters = new Set<{ pageId?: string; resolve: (h: Handoff | null) => void }>();
const pendingHandoffs: Handoff[] = [];

function agentStatus(): ServerMsg {
  const first = [...handoffWaiters][0];
  return { type: 'agent-status', waiting: handoffWaiters.size > 0, waitingPageId: first?.pageId, lastActivity, lastMessage };
}

function agentActivity(pageId: string, ids: string[], message: string) {
  lastActivity = Date.now();
  lastMessage = message;
  broadcast({ type: 'agent-activity', pageId, ids, message });
  broadcast(agentStatus());
}

// ---- HTTP API -------------------------------------------------------------------

const render = (page: Page) => (page.kind === 'doc' ? renderDocSvg(page) : renderPageSvg(page));

const getPage = (req: express.Request, res: express.Response): Page | undefined => {
  const page = pages.get(String(req.params.id));
  if (!page) res.status(404).json({ error: `No page with id ${req.params.id}. Call list_pages to see the pages.` });
  return page;
};

const MCP_PATH = [path.join(here, 'mcp.js'), path.join(here, '../dist-node/mcp.js')].map((p) => path.resolve(p)).find((p) => fs.existsSync(p))
  ?? path.resolve(here, '../dist-node/mcp.js');

// Installed from npm, agents run it by package name; from a checkout, by path.
const MCP_COMMAND = here.includes(`${path.sep}node_modules${path.sep}`) ? ['npx', '-y', '@antipr000/agentboard', 'mcp'] : ['node', MCP_PATH];

app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'agentboard', port: PORT, dataDir: DATA_DIR, mcpCommand: MCP_COMMAND, ui: Boolean(DIST) }));

app.get('/api/pages', (_req, res) => res.json(metas()));

/** Open a markdown file as a page (or return the page it's already open in). */
app.post('/api/files/open', (req, res) => {
  try { res.json(openFile(String(req.body?.path ?? ''))); } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

app.get('/api/files', (req, res) => {
  try { res.json(listFolder(req.query.dir ? String(req.query.dir) : undefined)); } catch { res.status(400).json({ error: "Can't open that folder." }); }
});

app.post('/api/pages', (req, res) => res.json(createPage(req.body?.title, req.body?.icon, req.body?.kind === 'board' ? 'board' : 'doc')));

app.get('/api/pages/:id', (req, res) => {
  const page = getPage(req, res);
  if (page) res.json(page);
});

app.patch('/api/pages/:id', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  const { title, icon, order } = req.body ?? {};
  if (typeof title === 'string') page.title = title;
  if (typeof icon === 'string') page.icon = icon;
  if (typeof order === 'number') page.order = order;
  page.updatedAt = Date.now();
  save(page);
  broadcast({ type: 'pages', pages: metas() });
  res.json(meta(page));
});

app.delete('/api/pages/:id', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  if (page.file) {
    // Closing a file page leaves the file and its ink where they are.
    flushFile(page);
    saveNow(page);
    fs.unwatchFile(page.file.path);
  }
  pages.delete(page.id);
  clearTimeout(saveTimers.get(page.id));
  versions.delete(page.id);
  fs.rmSync(path.join(PAGES_DIR, `${page.id}.json`), { force: true });
  if (!pages.size) createPage();
  broadcast({ type: 'page-deleted', pageId: page.id });
  broadcast({ type: 'pages', pages: metas() });
  res.json({ ok: true });
});

app.post('/api/pages/:id/ops', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  const author: Author = req.body?.author === 'user' ? 'user' : 'agent';
  applyToPage(page, req.body.ops as Op[], author);
  res.json({ version: page.version });
});

app.get('/api/pages/:id/describe', (req, res) => {
  const page = getPage(req, res);
  if (page?.file) { checkDisk(page); flushFile(page); }
  if (page) res.type('text/plain').send(page.kind === 'doc' ? describeDoc(page) : describePage(page));
});

app.get('/api/pages/:id/svg', (req, res) => {
  const page = getPage(req, res);
  if (page) res.type('image/svg+xml').send(render(page).svg);
});

app.get('/api/pages/:id/png', async (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    const { svg, width } = render(page);
    const maxW = Number(req.query.width) || 1600;
    const scale = Math.min(2, maxW / width);
    const png = new Resvg(svg, { fitTo: { mode: 'zoom', value: scale }, font: { loadSystemFonts: true, defaultFontFamily: 'Helvetica' } }).render().asPng();
    res.type('image/png').send(png);
  } catch (e) {
    res.status(500).json({ error: `Could not render PNG: ${(e as Error).message}` });
  }
});

/** Agent drawing: items reference each other by id; anything without x/y is laid out. */
app.post('/api/pages/:id/draw', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  try {
    const { items, direction, near, message } = req.body as { items: DrawItem[]; direction?: 'down' | 'right'; near?: string; message?: string };
    if (page.kind === 'doc') return void drawInSketch(page, req.body, res);
    const result = buildDraw(page.elements, items, { direction, near });
    applyToPage(page, result.ops, 'agent');
    agentActivity(page.id, result.created.map((e) => e.id), message || `Agent drew ${result.created.length} element${result.created.length === 1 ? '' : 's'}`);
    res.json({ version: page.version, ids: result.ids, created: result.created.map((e) => ({ id: e.id, type: e.type, label: e.label, x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.w), h: Math.round(e.h) })) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

/** Document pages: the agent's drawings go in a sketch area, created after `after_block_id` if not given. */
function drawInSketch(page: Page, body: { items: DrawItem[]; direction?: 'down' | 'right'; sketch_block_id?: string; after_block_id?: string; message?: string }, res: express.Response) {
  let doc = page.doc ?? emptyDoc();
  const result = buildDraw(page.elements, body.items, { direction: body.direction });
  const nodes = result.created.filter((e) => e.type !== 'connector');
  const box = contentBounds(nodes) ?? { x: 0, y: 0, w: 200, h: 120 };
  const need = Math.max(240, Math.round(box.h + 100));
  let sketchId = body.sketch_block_id;
  if (sketchId) {
    const node = findBlock(doc, sketchId);
    if (node?.type !== 'sketch') return void res.status(400).json({ error: `${sketchId} is not a sketch area. Leave sketch_block_id out to add one.` });
    if ((node.attrs?.height ?? 0) < need) doc = updateBlockAttrs(doc, sketchId, { height: need });
  } else {
    sketchId = newBid();
    doc = insertBlocks(doc, [{ type: 'sketch', attrs: { bid: sketchId, height: need } }, { type: 'paragraph' }], body.after_block_id);
  }
  const top = (positions(doc, page.layout).get(sketchId)?.top ?? 0) + 6;
  const dx = PAPER.margin + Math.max(0, (PAPER.column - box.w) / 2) - box.x;
  const dy = top + 50 - box.y;
  const placed = result.created.map((el) => {
    const moved = translated(el, dx, dy) as El;
    const bothBound = moved.type === 'connector' && moved.start.elementId && moved.end.elementId;
    const pinY = moved.type === 'connector' ? moved.start.y : moved.y + Math.min(moved.h / 2, 18);
    return bothBound ? { ...moved, layer: 'draw' } as El : { ...moved, layer: 'draw', anchor: { blockId: sketchId, dy: pinY - top + 6 } } as El;
  });
  if (doc !== page.doc) setDoc(page, doc, 'agent');
  const ops: Op[] = result.ops.map((o) => (o.op === 'upsert' ? { op: 'upsert', element: placed.find((p) => p.id === o.element.id)! } : o));
  applyToPage(page, ops, 'agent');
  agentActivity(page.id, placed.map((e) => e.id), body.message || `Agent sketched ${placed.length} element${placed.length === 1 ? '' : 's'}`);
  res.json({ version: page.version, ids: result.ids, sketch_block_id: sketchId, created: placed.map((e) => ({ id: e.id, type: e.type, label: e.label, x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.w), h: Math.round(e.h) })) });
}

/** Document pages: the agent edits the text with markdown, block by block. */
app.post('/api/pages/:id/text', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  if (page.kind !== 'doc') return void res.status(400).json({ error: 'This is a board, not a document page. Use draw instead.' });
  try {
    let doc = page.doc ?? emptyDoc();
    const before = new Set(docLines(doc).flatMap((l) => l.ids));
    for (const e of (req.body.edits ?? []) as { action: string; markdown?: string; after_block_id?: string; block_id?: string }[]) {
      if (e.action === 'insert') doc = insertBlocks(doc, markdownToDoc(e.markdown ?? ''), e.after_block_id);
      else if (e.action === 'replace') doc = replaceBlock(doc, String(e.block_id), markdownToDoc(e.markdown ?? ''));
      else if (e.action === 'delete') doc = deleteBlock(doc, String(e.block_id));
      else throw new Error(`Unknown action "${e.action}". Use insert, replace or delete.`);
    }
    doc = ensureIds(doc);
    setDoc(page, doc, 'agent');
    const fresh = docLines(doc).filter((l) => l.bid && !before.has(l.bid));
    agentActivity(page.id, [], req.body.message || 'Agent edited the text');
    res.json({ version: page.version, new_blocks: fresh.map((l) => ({ id: l.bid, text: l.md.slice(0, 80) })) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

/** A sticky note from the agent, placed beside an element without covering anything. */
app.post('/api/pages/:id/note', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  if (page.kind === 'doc') return void noteInMargin(page, req.body, res);
  const near = page.elements.find((e) => e.id === req.body.nearId && e.type !== 'connector');
  const item: DrawItem = { type: 'sticky', label: String(req.body.text ?? ''), fill: '#e9d5ff', w: 220 };
  const probe = buildDraw([], [item]).created[0];
  if (near) Object.assign(item, freeSpotNear(page.elements, near, probe.w, probe.h));
  const result = buildDraw(page.elements, [item]);
  applyToPage(page, result.ops, 'agent');
  agentActivity(page.id, result.created.map((e) => e.id), 'Agent left a note');
  res.json({ id: result.created[0].id, version: page.version });
});

/** Document pages: a margin note pinned to a block, or to the words it quotes (which get highlighted). */
function noteInMargin(page: Page, body: { text?: string; blockId?: string; quote?: string; nearId?: string }, res: express.Response) {
  let doc = page.doc ?? emptyDoc();
  let bid = body.blockId;
  let markId: string | undefined;
  if (body.quote) {
    markId = nanoid(8);
    const r = markQuote(doc, body.quote, markId);
    if (!r) return void res.status(400).json({ error: `Couldn't find the text "${body.quote}" on the page. Quote it exactly, or pass block_id.` });
    doc = r.doc;
    bid = r.bid;
  }
  if (!bid && body.nearId) bid = page.elements.find((e) => e.id === body.nearId)?.anchor?.blockId;
  const lines = docLines(doc);
  if (!bid || !lines.some((l) => l.ids.includes(bid!))) bid = bid && findBlock(doc, bid) ? bid : lines.at(-1)?.bid;
  if (!bid) return void res.status(400).json({ error: 'The page has no text to pin a note to.' });
  const top = positions(doc, page.layout).get(bid)?.top ?? PAPER.top;
  const x = PAPER.margin + PAPER.column + 40;
  const result = buildDraw([], [{ type: 'sticky', label: String(body.text ?? ''), fill: '#e9d5ff', w: 168, x, y: top }]);
  // Slide down the margin until it doesn't cover another note.
  const h = result.created[0].h;
  const inMargin = page.elements.filter((e) => e.type !== 'connector' && e.x + e.w > PAPER.margin + PAPER.column);
  let y = top;
  while (inMargin.some((e) => y < e.y + e.h + 12 && y + h + 12 > e.y)) y += 12;
  const note = { ...result.created[0], y, layer: 'note', anchor: { blockId: bid, dy: y + Math.min(h / 2, 18) - top, markId } } as El;
  if (doc !== page.doc) setDoc(page, doc, 'agent');
  applyToPage(page, [{ op: 'upsert', element: note }], 'agent');
  agentActivity(page.id, [note.id], 'Agent left a note');
  res.json({ id: note.id, block_id: bid, version: page.version });
}

app.post('/api/pages/:id/update', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  const { ops, missing } = buildUpdates(page.elements, req.body.updates as UpdateItem[]);
  if (ops.length) {
    applyToPage(page, ops, 'agent');
    agentActivity(page.id, ops.map((o) => (o.op === 'upsert' ? o.element.id : '')), req.body.message || `Agent updated ${ops.length} element${ops.length === 1 ? '' : 's'}`);
  }
  res.json({ version: page.version, updated: ops.length, missing });
});

app.post('/api/pages/:id/delete', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  const ids: string[] = req.body.ids ?? [];
  const existing = ids.filter((id) => page.elements.some((e) => e.id === id));
  if (existing.length) {
    applyToPage(page, existing.map((id) => ({ op: 'delete', id })), 'agent');
    agentActivity(page.id, [], req.body.message || `Agent removed ${existing.length} element${existing.length === 1 ? '' : 's'}`);
  }
  res.json({ version: page.version, deleted: existing, missing: ids.filter((id) => !existing.includes(id)) });
});

/** Long poll: resolves when the page changes after `since`, or after the timeout. */
app.get('/api/pages/:id/wait', (req, res) => {
  const page = getPage(req, res);
  if (!page) return;
  const since = Number(req.query.since ?? page.version);
  if (page.version > since) return void res.json({ changed: true, version: page.version });
  const timeout = Math.min(Number(req.query.timeout ?? 60), 600) * 1000;
  const done = () => { clearTimeout(t); res.json({ changed: true, version: pages.get(page.id)?.version }); };
  const t = setTimeout(() => { pageWaiters.get(page.id)?.delete(done); res.json({ changed: false, version: page.version }); }, timeout);
  pageWaiters.set(page.id, (pageWaiters.get(page.id) ?? new Set()).add(done));
});

/** The browser's "Hand to agent" button. */
app.post('/api/handoff', (req, res) => {
  const h: Handoff = { pageId: String(req.body.pageId), note: String(req.body.note ?? ''), at: Date.now() };
  const waiter = [...handoffWaiters].find((w) => !w.pageId || w.pageId === h.pageId);
  if (waiter) {
    handoffWaiters.delete(waiter);
    lastActivity = Date.now();
    lastMessage = 'Agent got your hand-off';
    waiter.resolve(h);
  } else {
    pendingHandoffs.push(h);
  }
  broadcast(agentStatus());
  res.json({ delivered: Boolean(waiter), queued: !waiter });
});

/** Agents wait here for the user to hand the board back. */
app.get('/api/handoff/wait', (req, res) => {
  const pageId = req.query.pageId ? String(req.query.pageId) : undefined;
  const queued = pendingHandoffs.findIndex((h) => !pageId || h.pageId === pageId);
  if (queued !== -1) return void res.json({ handoff: pendingHandoffs.splice(queued, 1)[0] });
  const timeout = Math.min(Number(req.query.timeout ?? 300), 1800) * 1000;
  const waiter = {
    pageId,
    resolve: (h: Handoff | null) => { clearTimeout(t); if (!res.writableEnded) res.json({ handoff: h }); broadcast(agentStatus()); },
  };
  const t = setTimeout(() => { handoffWaiters.delete(waiter); waiter.resolve(null); }, timeout);
  res.on('close', () => { if (handoffWaiters.delete(waiter)) { clearTimeout(t); broadcast(agentStatus()); } });
  handoffWaiters.add(waiter);
  broadcast(agentStatus());
});

app.post('/api/agent/message', (req, res) => {
  agentActivity(String(req.body.pageId ?? ''), [], String(req.body.message ?? ''));
  res.json({ ok: true });
});

for (const p of pages.values()) if (p.file) loadFilePage(p);
if (!pages.size) createPage('Getting started', '👋');

if (DIST) {
  app.use(express.static(DIST));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
}

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. AgentBoard may already be running at http://localhost:${PORT}; to use another port, set AGENTBOARD_PORT.` : e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`AgentBoard running at http://localhost:${PORT}${DIST ? '' : ' (API only; run `npm run dev` for the UI on :5173)'}`);
  console.log(`Boards are saved in ${DATA_DIR}`);
});
