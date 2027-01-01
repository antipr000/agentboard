#!/usr/bin/env node
// MCP server: gives Claude Code, Codex, Cursor and other agents tools to read, view and draw
// on AgentBoard, and to wait for the user to hand the board back. Starts the board server if needed.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_PORT } from '../shared/types';

const PORT = Number(process.env.AGENTBOARD_PORT || DEFAULT_PORT);
const BASE = process.env.AGENTBOARD_URL || `http://127.0.0.1:${PORT}`;
const here = path.dirname(fileURLToPath(import.meta.url));

// ---- Talking to the board server ----------------------------------------------------

async function health(): Promise<{ ui?: boolean } | null> {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

let starting: Promise<void> | null = null;

/** Starts the board server in the background if it isn't running yet. */
function ensureServer(): Promise<void> {
  starting ??= (async () => {
    if (await health()) return;
    const built = path.join(here, 'server.js');
    const [cmd, args] = fs.existsSync(built)
      ? [process.execPath, [built]]
      : ['npx', ['tsx', path.join(here, '../server/index.ts')]];
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env: { ...process.env, AGENTBOARD_PORT: String(PORT) }, cwd: path.join(here, '..') });
    child.unref();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await health()) return;
    }
    throw new Error(`Could not start the AgentBoard server on port ${PORT}. Start it yourself with "npx @soham1234/agentboard" (or "npm start" in a checkout).`);
  })().finally(() => { starting = null; });
  return starting;
}

async function api<T = unknown>(method: string, p: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  await ensureServer();
  const r = await fetch(`${BASE}${p}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const type = r.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await r.json() : type.startsWith('image/') ? Buffer.from(await r.arrayBuffer()) : await r.text();
  if (!r.ok) throw new Error((data as { error?: string })?.error ?? `Board server returned ${r.status}`);
  return data as T;
}

async function boardUrl(pageId?: string) {
  const h = await health();
  const origin = h?.ui ? `http://localhost:${PORT}` : 'http://localhost:5173';
  return pageId ? `${origin}/?page=${pageId}` : origin;
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true });

async function resolvePage(pageId?: string): Promise<string> {
  if (pageId) return pageId;
  const pages = await api<{ id: string; updatedAt: number }[]>('GET', '/api/pages');
  if (!pages.length) throw new Error('There are no boards yet. Call create_page first.');
  // Default to the board edited most recently.
  return [...pages].sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
}

// ---- Tools --------------------------------------------------------------------------

const server = new McpServer(
  { name: 'agentboard', version: '0.1.0' },
  {
    instructions: [
      'AgentBoard is shared between the user and you on their computer. It has two kinds of pages: document pages (text the user writes and draws on, like a textbook page with margins) and boards (infinite whiteboards). The user explains flows and plans by writing and drawing; treat a page as the spec.',
      'On a document page, read_page gives the text top to bottom with block ids, and lists each mark the user drew (circles, underlines, highlights, margin notes, arrows) under the line it is pinned to. Drawings are part of the page, on lines of their own ([drawing]); marks listed with ✎ are annotations on top of the text or of a drawing, usually feedback on it. Reply where it matters: add_note with quote= pins a note in the margin next to those exact words. Edit the text with edit_text (markdown). Drawings go into sketch areas via draw.',
      'To get a markdown plan reviewed, call open_file on it: the user marks it up like a printed draft, and you read each mark with the line it is on. Then edit the file as usual; the page follows and keeps the marks on their words. Delete a mark (delete_elements) once you have dealt with it.',
      'Workflow: read_page to get the board as text (shapes, connections, every path through the flow, and gaps). If it has freehand strokes or the layout matters, also call view_page to see it.',
      'Before building from a flow, go through the "Every path" list: each path is a case to implement and test. Raise the "Gaps" with the user, ideally by pinning add_note questions next to the shapes they concern, then call wait_for_user.',
      'To explain something visually, use draw: give items ids and connect them with arrows (from/to). Leave out x/y to have them laid out automatically.',
      'Keep the user in the loop: after drawing or asking questions, call wait_for_user so they can reply on the board and press "Hand to agent".',
    ].join('\n'),
  },
);

function openInBrowser(url: string) {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [url], { detached: true, stdio: 'ignore' }).unref();
}

const pageIdArg = z.string().optional().describe('Board id from list_pages. Defaults to the board edited most recently.');

server.registerTool('open_board', {
  title: 'Open the board',
  description: 'Starts the board if needed and opens it in the user\'s browser. Returns the URL.',
  inputSchema: { page_id: pageIdArg, open_browser: z.boolean().optional().describe('Open it in the browser (default true).') },
}, async ({ page_id, open_browser }) => {
  try {
    await ensureServer();
    const id = page_id ?? (await resolvePage().catch(() => undefined));
    const url = await boardUrl(id);
    if (open_browser !== false) {
      openInBrowser(url);
    }
    return text(`AgentBoard is open at ${url}`);
  } catch (e) { return fail(e); }
});

server.registerTool('list_pages', {
  title: 'List boards',
  description: 'Lists the pages (documents and boards) with their ids and titles, most recently edited first.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  try {
    const pages = await api<{ id: string; title: string; icon: string; kind?: string; updatedAt: number; version: number }[]>('GET', '/api/pages');
    const lines = [...pages].sort((a, b) => b.updatedAt - a.updatedAt).map((p) => `- ${p.icon} ${p.title} · ${p.kind === 'board' ? 'board' : 'document'} · page_id ${p.id} · edited ${new Date(p.updatedAt).toLocaleString()}`);
    return text(lines.join('\n') || 'No boards yet.');
  } catch (e) { return fail(e); }
});

server.registerTool('open_file', {
  title: 'Open a markdown file',
  description: 'Opens a markdown file (a plan, spec or README) as a page the user can read, edit and draw on, and returns it as text with every mark the user made listed under its line, with file line numbers. The file stays the source of truth: keep editing it with your normal tools and the page updates live, with marks staying on their words. Use it to get a plan reviewed: write the plan to a file, open_file, then wait_for_user. Also use it to read the marks on a file that is already open.',
  inputSchema: {
    path: z.string().describe('Path to the .md file, absolute or relative to the current project.'),
    show: z.boolean().optional().describe("Also show it in the user's browser (default false)."),
  },
}, async ({ path: file, show }) => {
  try {
    const p = await api<{ id: string }>('POST', '/api/files/open', { path: file.startsWith('~') ? file : path.resolve(file) });
    const url = await boardUrl(p.id);
    if (show) openInBrowser(url);
    return text(`Open at ${url}\n\n${await api<string>('GET', `/api/pages/${p.id}/describe`)}`);
  } catch (e) { return fail(e); }
});

server.registerTool('create_page', {
  title: 'Create a page',
  description: 'Creates a new page and returns its page_id: a document page (text you can draw on; the default) or a board (infinite whiteboard). Fill a document with edit_text.',
  inputSchema: {
    title: z.string().describe('Page title'),
    icon: z.string().optional().describe('One emoji'),
    kind: z.enum(['document', 'board']).optional().describe('Default document'),
  },
}, async ({ title, icon, kind }) => {
  try {
    const p = await api<{ id: string }>('POST', '/api/pages', { title, icon, kind: kind === 'board' ? 'board' : 'doc' });
    return text(`Created ${kind === 'board' ? 'board' : 'document page'} "${title}" with page_id ${p.id}. Open it for the user at ${await boardUrl(p.id)}`);
  } catch (e) { return fail(e); }
});

server.registerTool('read_page', {
  title: 'Read a page',
  description: 'Returns the page as text. Document pages: the text top to bottom with block ids, each mark the user drew listed under the line it is pinned to (e.g. "circle around \"3 times\"", margin notes), and the contents of sketch areas. Boards: every shape, connection and note with ids. Both include a flow analysis of diagrams: every path through the flow (each is a case to handle) and gaps such as decisions without labeled branches, dangling arrows, loops and dead ends.',
  inputSchema: { page_id: pageIdArg },
  annotations: { readOnlyHint: true },
}, async ({ page_id }) => {
  try {
    const id = await resolvePage(page_id);
    return text(await api<string>('GET', `/api/pages/${id}/describe`));
  } catch (e) { return fail(e); }
});

server.registerTool('view_page', {
  title: 'See a page',
  description: 'Returns a PNG picture of the page or board with everything drawn on it. Use it to read handwriting, freehand sketches and layout that text cannot capture.',
  inputSchema: { page_id: pageIdArg, width: z.number().optional().describe('Image width in pixels (default 1400)') },
  annotations: { readOnlyHint: true },
}, async ({ page_id, width }) => {
  try {
    const id = await resolvePage(page_id);
    const png = await api<Buffer>('GET', `/api/pages/${id}/png?width=${width ?? 1400}`);
    return { content: [{ type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' }, { type: 'text' as const, text: `Board ${id}. Element ids are in read_page.` }] };
  } catch (e) { return fail(e); }
});

const drawItem = z.object({
  id: z.string().optional().describe('Your own id for this item, so arrows can refer to it (e.g. "login"). Must not clash with ids already on the board.'),
  type: z.string().describe('box | ellipse (start/end) | decision (diamond) | text | sticky | frame | markdown | mermaid | arrow | component. A component kind (database, service, user, queue, cache, api, function, llm, agent, storage, browser, mobile, external, auth, cdn, loadbalancer, email, payments, webhook, worker, container, cloud, monitoring, scheduler, search, file, notification, chat, workflow, secrets, cluster, users) can also be used directly as the type.'),
  label: z.string().optional().describe('Text shown on the item or arrow.'),
  kind: z.string().optional().describe('For type "component": which component (see type).'),
  from: z.string().optional().describe('Arrows: id of the start item (new or already on the board).'),
  to: z.string().optional().describe('Arrows: id of the end item.'),
  routing: z.enum(['straight', 'elbow', 'curved']).optional().describe('Arrows: line style (default elbow).'),
  dashed: z.boolean().optional(),
  two_way: z.boolean().optional().describe('Arrows: arrowheads at both ends.'),
  no_arrow: z.boolean().optional().describe('Arrows: plain line with no arrowhead.'),
  content: z.string().optional().describe('Markdown blocks: the markdown.'),
  source: z.string().optional().describe('Mermaid blocks: the mermaid source.'),
  children: z.array(z.string()).optional().describe('Frames: ids of items to group; the frame is sized around them.'),
  x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
  color: z.string().optional().describe('Line color, e.g. #dc2626'),
  fill: z.string().optional().describe('Fill color, e.g. #dbeafe'),
});

server.registerTool('draw', {
  title: 'Draw',
  description: 'Draws shapes, components, notes and arrows. Give items ids and connect them with arrow items using from/to. Items without x/y are laid out automatically, which is usually best. On a document page the drawing goes into a sketch area: a new one after after_block_id (or at the end), or an existing one via sketch_block_id. Returns the real ids.',
  inputSchema: {
    page_id: pageIdArg,
    sketch_block_id: z.string().optional().describe('Document pages: draw into this existing sketch area.'),
    after_block_id: z.string().optional().describe('Document pages: put the new sketch area after this block.'),
    items: z.array(drawItem).min(1),
    direction: z.enum(['down', 'right']).optional().describe('Auto-layout direction (default down).'),
    near: z.string().optional().describe('Place auto-laid-out items next to this existing element id.'),
    message: z.string().optional().describe('Short note shown to the user, e.g. "Sketched the retry flow".'),
  },
}, async ({ page_id, items, direction, near, message, sketch_block_id, after_block_id }) => {
  try {
    const id = await resolvePage(page_id);
    const r = await api<{ ids: Record<string, string>; sketch_block_id?: string; created: { id: string; type: string; label?: string; x: number; y: number; w: number; h: number }[]; version: number }>('POST', `/api/pages/${id}/draw`, { items, direction, near, message, sketch_block_id, after_block_id });
    const lines = r.created.map((c) => `- [${c.id}] ${c.type}${c.label ? ` "${c.label}"` : ''}${c.type === 'connector' ? '' : ` at (${c.x}, ${c.y}) ${c.w}×${c.h}`}`);
    return text(`Drew ${r.created.length} item(s) on page ${id}${r.sketch_block_id ? ` in sketch area [${r.sketch_block_id}]` : ''} (version ${r.version}):\n${lines.join('\n')}`);
  } catch (e) { return fail(e); }
});

server.registerTool('update_elements', {
  title: 'Change elements',
  description: 'Edits existing elements by id: label, position, size, colors, markdown content, mermaid source, or which shapes an arrow connects.',
  inputSchema: {
    page_id: pageIdArg,
    updates: z.array(z.object({
      id: z.string(),
      label: z.string().optional(),
      x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
      color: z.string().optional(), fill: z.string().optional(), dashed: z.boolean().optional(),
      kind: z.string().optional(), content: z.string().optional(), source: z.string().optional(),
      from: z.string().optional(), to: z.string().optional(), routing: z.enum(['straight', 'elbow', 'curved']).optional(),
    })).min(1),
    message: z.string().optional(),
  },
}, async ({ page_id, updates, message }) => {
  try {
    const id = await resolvePage(page_id);
    const r = await api<{ updated: number; missing: string[] }>('POST', `/api/pages/${id}/update`, { updates, message });
    return text(`Updated ${r.updated} element(s).${r.missing.length ? ` Not found: ${r.missing.join(', ')}` : ''}`);
  } catch (e) { return fail(e); }
});

server.registerTool('delete_elements', {
  title: 'Remove elements',
  description: 'Removes elements by id. Arrows attached to a removed shape are removed too.',
  inputSchema: { page_id: pageIdArg, ids: z.array(z.string()).min(1), message: z.string().optional() },
  annotations: { destructiveHint: true },
}, async ({ page_id, ids, message }) => {
  try {
    const id = await resolvePage(page_id);
    const r = await api<{ deleted: string[]; missing: string[] }>('POST', `/api/pages/${id}/delete`, { ids, message });
    return text(`Removed ${r.deleted.length} element(s).${r.missing.length ? ` Not found: ${r.missing.join(', ')}` : ''}`);
  } catch (e) { return fail(e); }
});

server.registerTool('add_note', {
  title: 'Pin a note or question',
  description: 'Pins a note (marked as from the agent) where it applies, to ask the user a question or flag a gap. Document pages: it goes in the right margin beside the words in quote (which get highlighted) or beside block_id. Boards: next to near_id. The user can answer on the page.',
  inputSchema: {
    page_id: pageIdArg,
    text: z.string().describe('The question or note.'),
    quote: z.string().optional().describe('Document pages: the exact words on the page the note is about.'),
    block_id: z.string().optional().describe('Document pages: the block to put it beside.'),
    near_id: z.string().optional().describe('An element to pin it next to.'),
  },
}, async ({ page_id, text: note, near_id, quote, block_id }) => {
  try {
    const id = await resolvePage(page_id);
    const r = await api<{ id: string }>('POST', `/api/pages/${id}/note`, { text: note, nearId: near_id, quote, blockId: block_id });
    return text(`Pinned note [${r.id}]. Call wait_for_user to let the user answer.`);
  } catch (e) { return fail(e); }
});

server.registerTool('edit_text', {
  title: 'Edit the text of a document page',
  description: 'Changes the text of a document page with markdown (headings, lists, - [ ] to-dos, > quotes, code fences, ```mermaid diagrams, ```sketch for an empty sketch area). Each edit inserts new blocks after a block (or at the end), replaces a block, or deletes one. Block ids come from read_page. Ink pinned to a replaced block stays with it.',
  inputSchema: {
    page_id: pageIdArg,
    edits: z.array(z.object({
      action: z.enum(['insert', 'replace', 'delete']),
      markdown: z.string().optional().describe('insert / replace: the new text as markdown.'),
      after_block_id: z.string().optional().describe('insert: put it after this block (default: end of page).'),
      block_id: z.string().optional().describe('replace / delete: the block to change.'),
    })).min(1),
    message: z.string().optional().describe('Short note shown to the user.'),
  },
}, async ({ page_id, edits, message }) => {
  try {
    const id = await resolvePage(page_id);
    const r = await api<{ version: number; new_blocks: { id: string; text: string }[] }>('POST', `/api/pages/${id}/text`, { edits, message });
    return text(`Updated the text (version ${r.version}).${r.new_blocks.length ? `\nNew blocks:\n${r.new_blocks.map((b) => `- [${b.id}] ${b.text}`).join('\n')}` : ''}`);
  } catch (e) { return fail(e); }
});

server.registerTool('wait_for_user', {
  title: 'Wait for the user',
  description: 'Waits until the user presses "Hand to agent" on the board (optionally with a message), then returns their message and the current board. Use it after drawing or asking questions so the user can respond on the board. If it times out, you can call it again.',
  inputSchema: {
    page_id: z.string().optional().describe('Only wait for a hand-off from this board.'),
    timeout_seconds: z.number().optional().describe('How long to wait (default 300, max 1800).'),
  },
}, async ({ page_id, timeout_seconds }) => {
  try {
    await ensureServer();
    const t = Math.min(timeout_seconds ?? 300, 1800);
    await api('POST', '/api/agent/message', { pageId: page_id, message: 'Agent is waiting for you to hand the board back' });
    const q = new URLSearchParams({ timeout: String(t) });
    if (page_id) q.set('pageId', page_id);
    const r = await api<{ handoff: { pageId: string; note: string } | null }>('GET', `/api/handoff/wait?${q}`, undefined, (t + 15) * 1000);
    if (!r.handoff) return text(`The user has not handed the board back yet (waited ${t}s). Call wait_for_user again to keep waiting, or carry on.`);
    const board = await api<string>('GET', `/api/pages/${r.handoff.pageId}/describe`);
    return text(`The user handed you board ${r.handoff.pageId}.\nTheir message: ${r.handoff.note || '(none)'}\n\n${board}`);
  } catch (e) { return fail(e); }
});

server.registerTool('wait_for_changes', {
  title: 'Wait for edits',
  description: 'Waits until the board changes (the user draws or edits something), then returns the updated board. Use it to follow along while the user sketches.',
  inputSchema: {
    page_id: pageIdArg,
    since_version: z.number().optional().describe('Version from read_page; defaults to the current version.'),
    timeout_seconds: z.number().optional().describe('Default 120, max 600.'),
  },
}, async ({ page_id, since_version, timeout_seconds }) => {
  try {
    const id = await resolvePage(page_id);
    const t = Math.min(timeout_seconds ?? 120, 600);
    const since = since_version ?? (await api<{ version: number }>('GET', `/api/pages/${id}`)).version;
    const r = await api<{ changed: boolean }>('GET', `/api/pages/${id}/wait?since=${since}&timeout=${t}`, undefined, (t + 15) * 1000);
    if (!r.changed) return text(`No changes in ${t}s.`);
    // Let a burst of edits settle before reading.
    await new Promise((res) => setTimeout(res, 1200));
    return text(await api<string>('GET', `/api/pages/${id}/describe`));
  } catch (e) { return fail(e); }
});

await server.connect(new StdioServerTransport());
