import fs from 'node:fs';
import { execSync } from 'node:child_process';

const { parseFile, composeFile, sourceText, blockMd, markdownToDoc } = await import('../shared/md');
const { mergeFile, reattach, mergeDocs, mapRange } = await import('../shared/merge');
const { ensureIds, markQuote, markedText, plainText } = await import('../shared/doc');
let bad = 0; const ok = (n: string, c: boolean, x?: unknown) => { if (!c) { bad++; console.log('FAIL', n, x ?? ''); } else console.log('ok  ', n); };
const load = (t: string) => { const { lead, segments } = parseFile(t); return { file: { lead, blocks: [] as any[] }, ...(() => { const m = mergeFile([], { type: 'doc', content: [] }, segments); return { doc: m.doc, blocks: m.blocks }; })() }; };

// 1. Every markdown file in node_modules: reading then writing gives back identical bytes, and most blocks are editable.
const files = execSync('find node_modules -name "*.md" -size -200k | head -400', { maxBuffer: 1e8 }).toString().trim().split('\n');
let same = 0, rawN = 0, total = 0, second = 0; const rawKinds: Record<string, number> = {};
for (const f of files) {
  const t = fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '').replace(/\r\n/g, '\n');
  const { file, doc, blocks } = load(t);
  const out = composeFile({ lead: file.lead, blocks }, doc);
  if (out.text === t) same++; else if (bad++ < 5) console.log('DIFF', f);
  for (const n of doc.content) { total++; if (n.type === 'rawBlock') { rawN++; const k = n.attrs.source.trim()[0]; rawKinds[k] = (rawKinds[k] ?? 0) + 1; } }
}
ok(`${same}/${files.length} files round-trip exactly; ${rawN}/${total} blocks raw`, same === files.length, rawKinds);

// 2. Editing one paragraph changes only that paragraph.
const plan = `---\ntitle: Plan\n---\n# Retry plan\n\nWe retry **3 times** with \`backoff\` before\nfailing the job.\n\n* first item\n* second item\n  wrapped line\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n#### Deep heading\nText right after.\n\n1. one\n\n   \`\`\`ts\n   x\n   \`\`\`\n2. two\n`;
let p = load(plan);
const edit = (doc: any, find: string, to: string): any => JSON.parse(JSON.stringify(doc).replace(find, to));
let e = composeFile({ lead: '', blocks: p.blocks }, edit(p.doc, 'second item wrapped line', 'second thing'));
ok('edit one list item', e.text === plan.replace('second item\n  wrapped line', 'second thing'), e.text);
e = composeFile({ lead: '', blocks: p.blocks }, edit(p.doc, 'Text right after.', 'Changed.'));
ok('edit paragraph under heading keeps spacing', e.text === plan.replace('Text right after.', 'Changed.'), e.text);

// 3. Ink never changes the markdown.
let mk = markQuote(p.doc, '3 times', 'm1')!; mk = markQuote(mk.doc, 'times with', 'm2') ?? mk;
ok('ink leaves file identical', composeFile({ lead: '', blocks: p.blocks }, mk.doc).text === plan);

// 4. Nested marks.
for (const s of ['**a *b* c** d', '*a **b** c*', '***both* bold**', '~~x **y**~~ `c` [l **b**](http://u)', '**`code`** x', 'snake_case_name 2 * 3 * 4', '\\*esc\\* <b>h</b> ![i](p) https://a.com'])
  ok(`inline ${s}`, markdownToDoc(blockMd(markdownToDoc(s)[0])).map((n: any) => JSON.stringify(n)).join() === markdownToDoc(s).map((n: any) => JSON.stringify(n)).join(), blockMd(markdownToDoc(s)[0]));

// 5. File rewritten by an agent: marks follow.
const els = (marks: any[]) => marks.map((a, i) => ({ id: `e${i}`, type: 'path', anchor: a }) as any);
const bidOf = (d: any, t: string) => { let b: any; const w = (n: any) => { if (n.attrs?.bid && plainText(n).includes(t)) b = n.attrs.bid; n.content?.forEach(w); }; w(d); return b; };
let d = markQuote(p.doc, '3 times', 'm1')!.doc; d = markQuote(d, 'first item', 'm3')!.doc; d = markQuote(d, 'Text right after', 'm4')!.doc;
const E = els([{ blockId: bidOf(d, '3 times'), markId: 'm1', dy: 0 }, { blockId: bidOf(d, 'first item'), markId: 'm3', dy: 0 }, { blockId: bidOf(d, 'Text right'), markId: 'm4', dy: 0 }, { blockId: bidOf(d, 'Deep heading'), dy: 4 }]);
const v2 = plan.replace('# Retry plan', '# Retry plan v2\n\nNew intro paragraph here.').replace('We retry **3 times**', 'The worker will retry **5 times**').replace('* first item\n', '* zeroth\n* first item, now longer\n').replace('Text right after.\n', '');
let m = mergeFile(p.blocks, d, parseFile(v2).segments); let r = reattach(d, m.doc, E);
ok('3 times -> 5 times', markedText(r.doc, 'm1') === '5 times', markedText(r.doc, 'm1'));
ok('list item mark follows', markedText(r.doc, 'm3') === 'first item', markedText(r.doc, 'm3'));
ok('deleted text detaches exactly one mark', r.lost === 1 && r.changed[0].id === 'e2', r.changed);
ok('no phantom writes', composeFile({ lead: '', blocks: m.blocks }, r.doc).text === v2);
const E2 = E.map((x: any) => r.changed.find((c: any) => c.id === x.id) ?? x);
const m3 = mergeFile(m.blocks, r.doc, parseFile(plan).segments); const r3 = reattach(r.doc, m3.doc, E2);
ok('text comes back, mark comes back', r3.found === 1 && markedText(r3.doc, 'm4') === 'Text right after', r3);

// 6. Unsaved edit on the page + different edit on disk: both kept.
m = mergeFile(p.blocks, edit(p.doc, 'Text right after.', 'My edit.'), parseFile(plan.replace('* first item', '* FIRST')).segments);
let t = composeFile({ lead: '', blocks: m.blocks }, m.doc).text;
ok('both edits survive', t.includes('My edit.') && t.includes('* FIRST') && m.conflicts === 0, t);
m = mergeFile(p.blocks, edit(p.doc, 'Text right after.', 'Text right after, mine. My edit.'), parseFile(plan.replace('Text right after.', 'Text right after, theirs.')).segments);
t = composeFile({ lead: '', blocks: m.blocks }, m.doc).text;
ok('same paragraph: both kept', t.includes('My edit.') && t.includes('Text right after, theirs.') && m.conflicts === 1, t);

// 7. Drawings stay after the paragraph they followed; stale browser copy merges.
const withRow = { ...p.doc, content: p.doc.content.flatMap((n: any) => plainText(n).startsWith('We retry') ? [n, { type: 'sketch', attrs: { bid: 'row', height: 90, auto: true } }] : [n]) };
m = mergeFile(p.blocks, withRow, parseFile(v2).segments);
let i = m.doc.content!.findIndex((n: any) => n.attrs.bid === 'row');
ok('drawing keeps its place', plainText(m.doc.content![i - 1]).startsWith('The worker'), i);
ok('drawing not written to file', composeFile({ lead: '', blocks: m.blocks }, m.doc).text === v2);
const cur = edit(p.doc, 'first item', 'AGENT'); const loc = edit(p.doc, 'Text right after.', 'USER');
const g = JSON.stringify(mergeDocs(p.doc, loc, cur)); ok('stale copy merge', g.includes('AGENT') && g.includes('USER'));
console.log(bad ? `${bad} FAILED` : 'ALL OK');
process.exit(bad ? 1 : 0);
