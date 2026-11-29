// Mind-map geometry. A link points from parent to child; the first link into a note is its tree parent.

const COLUMN = 240;
const ROW = 64;

export function tree(notes, links) {
  const children = new Map(Object.keys(notes).map((id) => [id, []]));
  const parent = new Map();
  const isAncestor = (a, id) => {
    for (let p = id; p; p = parent.get(p)) if (p === a) return true;
    return false;
  };
  for (const l of Object.values(links)) {
    if (!notes[l.source] || !notes[l.target] || parent.has(l.target) || isAncestor(l.target, l.source)) continue;
    parent.set(l.target, l.source);
    children.get(l.source).push(l.target);
  }
  const roots = Object.keys(notes).filter((id) => !parent.has(id));
  return { children, parent, roots };
}

/** Where a new child of `id` should appear: away from the root, under its siblings. */
export function childPosition(id, notes, links) {
  const { children, parent } = tree(notes, links);
  const note = notes[id];
  const kids = children.get(id).map((k) => notes[k]);
  let side = 1;
  if (parent.has(id)) side = note.x < notes[parent.get(id)].x ? -1 : 1;
  else if (kids.filter((k) => k.x < note.x).length < kids.filter((k) => k.x >= note.x).length) side = -1;
  const same = kids.filter((k) => (side < 0 ? k.x < note.x : k.x >= note.x));
  const y = same.length ? Math.max(...same.map((k) => k.y)) + ROW : note.y;
  return { x: Math.round(note.x + side * COLUMN), y: Math.round(y) };
}

/** Tidy positions for every note. Root branches alternate right and left. */
export function autoLayout(notes, links) {
  const { children, roots } = tree(notes, links);
  const heights = new Map();
  const height = (id) => {
    if (!heights.has(id)) {
      heights.set(id, Math.max(ROW, children.get(id).reduce((sum, k) => sum + height(k), 0)));
    }
    return heights.get(id);
  };
  const out = {};
  const place = (id, x, y, side) => {
    out[id] = { x: Math.round(x), y: Math.round(y) };
    stack(children.get(id), x + side * COLUMN, y, side);
  };
  const stack = (ids, x, middle, side) => {
    let top = middle - ids.reduce((sum, k) => sum + height(k), 0) / 2;
    for (const k of ids) {
      place(k, x, top + height(k) / 2, side);
      top += height(k);
    }
  };
  let top = 0;
  for (const root of roots) {
    const right = children.get(root).filter((_, i) => i % 2 === 0);
    const left = children.get(root).filter((_, i) => i % 2 === 1);
    const total = Math.max(ROW, ...[right, left].map((side) => side.reduce((sum, k) => sum + height(k), 0)));
    const middle = top + total / 2;
    out[root] = { x: 0, y: Math.round(middle) };
    stack(right, COLUMN, middle, 1);
    stack(left, -COLUMN, middle, -1);
    top += total + ROW;
  }
  return out;
}
