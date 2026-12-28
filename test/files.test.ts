// Runs the real server against a temporary folder and checks how it treats files on disk.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { DocNode, Page } from '../shared/types';

const PORT = 7600 + (process.pid % 300);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-test-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
let failed = 0;
const ok = (name: string, pass: boolean, info?: unknown) => { console.log(pass ? 'ok  ' : 'FAIL', name, pass ? '' : info ?? ''); if (!pass) failed++; };

let server: ChildProcess;
async function until(check: () => unknown | Promise<unknown>, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await check()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 40)); }
  return false;
}
async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, AGENTBOARD_PORT: String(PORT), AGENTBOARD_DIR: path.join(tmp, 'data') }, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(`${BASE}/api/health`)).ok))) throw new Error('server did not start');
}
const stop = () => new Promise<void>((r) => { server.once('exit', () => r()); server.kill('SIGTERM'); });
const post = async (p: string, body: unknown) => (await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const page = async (id: string): Promise<Page> => (await fetch(`${BASE}/api/pages/${id}`)).json() as Promise<Page>;
const describe = async (id: string) => (await fetch(`${BASE}/api/pages/${id}/describe`)).text();
const connect = () => new Promise<WebSocket>((r) => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`); ws.once('open', () => r(ws)); });
const swap = <T>(v: T, a: string, b: string): T => JSON.parse(JSON.stringify(v).replace(a, b));
const bidOf = (d: DocNode, text: string): string => d.content!.find((n) => JSON.stringify(n).includes(text))!.attrs!.bid;

async function main() {
  const f = path.join(repo, 'PLAN.md');
  const read = () => fs.readFileSync(f, 'utf8');
  const original = '# Plan\r\n\r\nRetry *3 times*.\r\n\r\n* one\r\n* two\r\n\r\n| a |\r\n|---|\r\n| 1 |\r\n\r\nLast line.\r\n';
  fs.writeFileSync(f, original);
  await start();
  const { id } = await post('/api/files/open', { path: f }) as Page;
  ok('opening the same file twice gives one page', (await post('/api/files/open', { path: f }) as Page).id === id);
  await describe(id);
  ok('opening leaves the file alone', read() === original && !fs.existsSync(path.join(repo, '.agentboard')));

  const ws = await connect();
  const sendDoc = (doc: DocNode, seen: number, clientId = 'A') => ws.send(JSON.stringify({ type: 'doc', pageId: id, doc, seen, clientId }));
  let p = await page(id);
  sendDoc(swap(p.doc!, 'Last line.', 'Last line, edited.'), p.docRev!);
  await until(() => read().includes('edited'));
  ok('an edit changes only its paragraph and keeps CRLF', read() === original.replace('Last line.', 'Last line, edited.'), JSON.stringify(read()));

  // The agent rewrites the file while the browser still has the old text and sends an edit of its own.
  p = await page(id);
  const stale = p.doc!, seen = p.docRev!;
  fs.writeFileSync(f, read().replace('* one', '* ONE from agent'));
  await until(async () => JSON.stringify((await page(id)).doc).includes('ONE from agent'));
  sendDoc(swap(stale, 'edited.', 'edited twice.'), seen);
  await until(() => read().includes('twice'));
  ok('edits made at the same time both survive', read().includes('* ONE from agent') && read().includes('edited twice.'), read());

  // The file changes, and an edit arrives before the server has noticed.
  p = await page(id);
  fs.writeFileSync(f, read().replace('# Plan', '# Plan B'));
  sendDoc(swap(p.doc!, 'edited twice.', 'edited thrice.'), p.docRev!);
  await until(() => read().includes('thrice'));
  ok('a change the server had not seen yet is not overwritten', read().includes('# Plan B') && read().includes('thrice'), read());

  // Ink: one mark on words, one on a paragraph, and a drawing with a row of its own.
  p = await page(id);
  const para = bidOf(p.doc!, '3 times');
  const doc = { ...p.doc!, content: p.doc!.content!.flatMap((n) => (n.attrs!.bid === para
    ? [{ ...n, content: n.content!.map((c) => (c.text === '3 times' ? { ...c, marks: [...c.marks!, { type: 'inkAnchor', attrs: { id: 'w1', tone: null } }] } : c)) }, { type: 'sketch', attrs: { bid: 'row1', height: 80, auto: true } }]
    : [n])) } as DocNode;
  sendDoc(doc, p.docRev!);
  const el = (eid: string, anchor: object) => ({ id: eid, type: 'rect', x: 200, y: 200, w: 60, h: 24, author: 'user', updatedAt: 1, style: { stroke: '#000', fill: 'none', strokeWidth: 2, dash: 'solid', fontSize: 16, textColor: '#000', align: 'center' }, anchor });
  ws.send(JSON.stringify({ type: 'ops', pageId: id, clientId: 'A', ops: [['e1', { blockId: para, dy: 0, markId: 'w1', mdx: 0, mdy: 0 }], ['e2', { blockId: bidOf(p.doc!, 'thrice'), dy: 5 }], ['e3', { blockId: 'row1', dy: 20 }]].map(([i, a]) => ({ op: 'upsert', element: el(i as string, a as object) })) }));
  const inkFile = path.join(repo, '.agentboard/PLAN.md.ink.json');
  await until(() => JSON.parse(fs.readFileSync(inkFile, 'utf8')).elements.length === 3);
  ok('ink is saved beside the file, not in it', !read().includes('sketch') && fs.existsSync(inkFile));

  // Everything stops; the file is rewritten; everything starts again.
  ws.close();
  await stop();
  fs.writeFileSync(f, read().replace('Retry *3 times*', 'We will retry *5 times*').replace('Last line, edited thrice.\r\n', ''));
  const rewritten = read();
  await start();
  let text = await describe(id);
  ok('after a restart the mark is on the new words', /"5 times"/.test(text), text);
  ok('the mark on the deleted paragraph is listed separately', /Marks whose text is gone[^]*\[e2\][^]*edited thrice/.test(text), text);
  ok('the drawing kept its place', text.indexOf('[row1]') > text.indexOf('5 times') && text.indexOf('[row1]') < text.indexOf('ONE from agent'), text);
  ok('catching up did not touch the file', read() === rewritten);

  // Moved away and back.
  fs.renameSync(f, `${f}.bak`);
  ok('a missing file is noticed', await until(async () => (await page(id)).file?.missing));
  ok('and is not recreated', !fs.existsSync(f));
  fs.renameSync(`${f}.bak`, f);
  ok('and picked up again when it returns', await until(async () => !(await page(id)).file?.missing));

  // Close it, then open it as if on another computer that only has the repo.
  await fetch(`${BASE}/api/pages/${id}`, { method: 'DELETE' });
  ok('closing keeps the file and the ink', fs.existsSync(f) && fs.existsSync(inkFile));
  const again = await post('/api/files/open', { path: f }) as Page;
  text = await describe(again.id);
  ok('reopening brings the ink back', /"5 times"/.test(text) && text.includes('[row1]'), text);
  await post(`/api/pages/${again.id}/delete`, { ids: ['e1', 'e2', 'e3'] });
  const ws2 = await connect();
  p = await page(again.id);
  ws2.send(JSON.stringify({ type: 'doc', pageId: again.id, clientId: 'B', seen: p.docRev, doc: { ...p.doc, content: p.doc!.content!.filter((n) => n.type !== 'sketch') } }));
  ok('clearing all ink removes the ink file', await until(() => !fs.existsSync(path.join(repo, '.agentboard'))));
  ws2.close();
}

main().catch((e) => { console.log('FAIL', e); failed++; }).finally(async () => {
  if (server && server.exitCode === null) await stop();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : 'ALL OK');
  process.exit(failed ? 1 : 0);
});
