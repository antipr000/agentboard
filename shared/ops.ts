import type { El, Op } from './types';

/**
 * Applies operations to a page's element list and returns the new list.
 * Deleting an element also deletes the connectors attached to it, so the browser and
 * the server always end up with the same board.
 */
export function applyOps(elements: El[], ops: Op[]): El[] {
  let els = elements;
  for (const o of ops) {
    switch (o.op) {
      case 'upsert': {
        const i = els.findIndex((e) => e.id === o.element.id);
        if (i === -1) els = [...els, o.element];
        else {
          els = els.slice();
          els[i] = o.element;
        }
        break;
      }
      case 'delete': {
        if (!els.some((e) => e.id === o.id)) break;
        els = els.filter(
          (e) => e.id !== o.id && !(e.type === 'connector' && (e.start.elementId === o.id || e.end.elementId === o.id)),
        );
        break;
      }
      case 'front':
      case 'back': {
        const ids = new Set(o.ids);
        const moving = els.filter((e) => ids.has(e.id));
        const rest = els.filter((e) => !ids.has(e.id));
        els = o.op === 'front' ? [...rest, ...moving] : [...moving, ...rest];
        break;
      }
    }
  }
  return els;
}

/** Operations that turn `after` back into `before` (used for undo and redo). */
export function diffOps(after: El[], before: El[]): Op[] {
  const a = new Map(after.map((e) => [e.id, e]));
  const b = new Map(before.map((e) => [e.id, e]));
  const ops: Op[] = [];
  for (const [id] of a) if (!b.has(id)) ops.push({ op: 'delete', id });
  for (const el of before) {
    const cur = a.get(el.id);
    if (!cur || cur !== el) ops.push({ op: 'upsert', element: el });
  }
  // Restore stacking order if it changed.
  const orderBefore = before.map((e) => e.id).join(',');
  const orderAfter = applyOps(after, ops).map((e) => e.id).join(',');
  if (orderBefore !== orderAfter) ops.push({ op: 'back', ids: before.map((e) => e.id) });
  return ops;
}
