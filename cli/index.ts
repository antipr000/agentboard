#!/usr/bin/env node
// The `agentboard` command: start the board, open a markdown file on it, or run the MCP server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_PORT } from '../shared/types';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const PORT = Number(process.env.AGENTBOARD_PORT || DEFAULT_PORT);
const BASE = `http://127.0.0.1:${PORT}`;

const HELP = `AgentBoard: pages and boards you and your coding agent write and draw on together.

  agentboard              Start AgentBoard and open it in your browser
  agentboard PLAN.md      Open a markdown file to mark up
  agentboard mcp          Run the MCP server (this is what your agent runs)

Options
  --no-open               Don't open the browser
  -v, --version           Show the version
  -h, --help              Show this help

Environment
  AGENTBOARD_PORT         Port to use (default ${DEFAULT_PORT})
  AGENTBOARD_DIR          Where pages are saved (default ~/.agentboard)`;

/** true: AgentBoard is on the port. false: nothing is. null: something else is. */
async function running(): Promise<boolean | null> {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return ((await r.json()) as { name?: string }).name === 'agentboard' ? true : null;
  } catch (e) {
    return (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED' ? false : null;
  }
}

function openInBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(cmd, [url], { detached: true, stdio: 'ignore' }).on('error', () => { /* no browser here: the URL is printed */ }).unref();
}

const load = (file: string) => import(pathToFileURL(path.join(here, file)).href);
const quit = (message: string): never => { console.error(message); process.exit(1); };

async function main() {
  if (args[0] === 'mcp') return void (await load('mcp.js'));
  if (args.includes('-h') || args.includes('--help')) return console.log(HELP);
  if (args.includes('-v') || args.includes('--version')) return console.log(JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8')).version);
  const unknown = args.find((a) => a.startsWith('-') && a !== '--no-open');
  if (unknown) quit(`Unknown option ${unknown}\n\n${HELP}`);
  const file = args.find((a) => !a.startsWith('-'));
  if (file && !fs.existsSync(file)) quit(`There is no file at ${path.resolve(file)}.`);

  const up = await running();
  if (up === null) quit(`Port ${PORT} is being used by another program. Pick another one: AGENTBOARD_PORT=7421 agentboard`);
  if (up) console.log(`AgentBoard is already running at http://localhost:${PORT}`);
  else {
    await load('server.js');
    for (let i = 0; i < 50 && !(await running()); i++) await new Promise((r) => setTimeout(r, 100));
  }

  let url = `http://localhost:${PORT}`;
  if (file) {
    const r = await fetch(`${BASE}/api/files/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: path.resolve(file) }) });
    const page = (await r.json()) as { id?: string; error?: string };
    if (page.id) { url += `/?page=${page.id}`; console.log(`${path.basename(file)} is open at ${url}`); }
    else { console.error(page.error ?? 'Could not open that file.'); process.exitCode = 1; }
  }
  if (!args.includes('--no-open')) openInBrowser(url);
}

main().catch((e) => quit(`Could not start AgentBoard: ${(e as Error).message}`));
