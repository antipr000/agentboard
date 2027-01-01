// Drawing and annotation layers: which drawing a stroke joins, where a new one goes, and what agents read.
import { toMap } from '../shared/geometry';
import { describeDoc } from '../shared/docRender';
import type { El, Page } from '../shared/types';
import { clusters, isDrawing, rowFor, rowOf, spotFor, type TopBlock } from '../src/page/room';

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); if (!ok) failed++; };

const block = (bid: string, top: number, bottom: number, type = 'paragraph', blank = false): TopBlock => ({ bid, pos: 0, size: 2, type, auto: type === 'sketch', blank, top, bottom });
const box = (y: number, h: number) => ({ x: 300, y, w: 100, h });
const style = { stroke: '#000', fill: '#fff', strokeWidth: 2, dash: 'solid', fontSize: 16, textColor: '#000', align: 'center' } as const;
const el = (id: string, y: number, more: object = {}) => ({ id, type: 'rect', x: 300, y, w: 120, h: 40, style, author: 'user', updatedAt: 1, ...more }) as unknown as El;

const text = [block('a', 100, 133), block('b', 133, 166), block('c', 166, 199)];
eq('over the top half of a line: that line moves below', spotFor(text, box(140, 80)), { prev: 0, shift: 0 });
eq('over the bottom half: the line stays, the drawing clears it', spotFor(text, box(156, 80)), { prev: 1, shift: 14 });
eq('just touching a line: nothing shifts', spotFor(text, box(162, 80)), { prev: 1, shift: 0 });
eq('above everything: clears the title', spotFor(text, box(40, 80)), { prev: -1, shift: 64 });
eq('below everything', spotFor(text, box(400, 80)), { prev: 2, shift: 0 });

const rows = [block('r1', 200, 300, 'sketch'), block('r2', 500, 600, 'sketch')];
eq('on a drawing joins it', rowFor(box(250, 40), rows, null)?.bid, 'r1');
eq('barely touching a finished drawing does not', rowFor(box(290, 100), rows, null)?.bid, undefined);
eq('near the one being worked on joins it', rowFor(box(330, 40), rows, 'r1')?.bid, 'r1');
eq('near a finished one does not', rowFor(box(330, 40), rows, null)?.bid, undefined);

const ids = new Set(['r1']);
const shape = el('s1', 210, { layer: 'draw', label: 'Auth', anchor: { blockId: 'r1', dy: 28 } });
const other = el('s2', 210, { layer: 'draw', anchor: { blockId: 'r2', dy: 28 } });
const arrow = (a?: string, b?: string) => ({ ...el('k', 0), type: 'connector', start: { x: 0, y: 0, elementId: a }, end: { x: 9, y: 9, elementId: b }, routing: 'elbow' }) as unknown as El;
const map = toMap([shape, other]);
eq('an annotation is never part of a drawing', isDrawing(el('n', 210, { layer: 'note', anchor: { blockId: 'r1', dy: 5 } }), ids), false);
eq('old marks without a layer: in a drawing', isDrawing(el('o', 210, { anchor: { blockId: 'r1', dy: 5 } }), ids), true);
eq('old marks without a layer: on text', isDrawing(el('o', 210, { anchor: { blockId: 'a', dy: 5 } }), ids), false);
eq('an arrow belongs with its shape', rowOf(arrow('s1'), map), 'r1');
eq('an arrow between two drawings belongs to neither', rowOf(arrow('s1', 's2'), map), undefined);
eq('strokes close together are one drawing', clusters([el('1', 0), el('2', 60), el('3', 300)], new Map()).map((g) => g.length), [2, 1]);

const page = {
  id: 'p', title: 'T', icon: '', kind: 'doc', order: 0, createdAt: 0, updatedAt: 0, version: 1,
  doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { bid: 'a' }, content: [{ type: 'text', text: 'Hello' }] }, { type: 'sketch', attrs: { bid: 'r1', height: 100, auto: true } }] },
  elements: [shape, el('n1', 205, { type: 'ellipse', w: 140, h: 50, layer: 'note', anchor: { blockId: 'r1', dy: 23 } })],
} as unknown as Page;
const read = describeDoc(page);
eq('agents see the annotation as feedback on the shape', /✎ \[n1\] circle on "Auth" in the drawing/.test(read), true);
eq('and not as part of the drawing', read.split('✎')[0].includes('[n1]'), false);

console.log(failed ? `${failed} FAILED` : 'ALL OK');
process.exit(failed ? 1 : 0);
