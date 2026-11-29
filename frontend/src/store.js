import { useCallback, useEffect, useRef, useState } from 'react';

export async function send(body) {
  const res = await fetch('/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Node returned ${res.status}`);
  return data;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

const applyOps = (doc, ops) => {
  const next = { ...doc };
  for (const { action, kind, id, value } of ops) {
    next[kind] = { ...next[kind] };
    if (action === 'put') next[kind][id] = value;
    else delete next[kind][id];
  }
  return next;
};

const empty = {
  status: { mode: 'idle' },
  doc: { note: {}, link: {} },
  peers: [],
  files: [],
  transfer: null,
  packets: [],
  series: [],
  totals: { TCP: { count: 0, bytes: 0 }, UDP: { count: 0, bytes: 0 } },
};

export const BEATS = ['beat', 'beat_ack', 'peers'];

// Periodic traffic and real messages are capped separately, so one never evicts the other.
function addPacket(list, packet) {
  const beat = BEATS.includes(packet.info);
  const next = [...list, packet];
  const same = (p) => BEATS.includes(p.info) === beat;
  if (next.filter(same).length > (beat ? 60 : 300)) next.splice(next.findIndex(same), 1);
  return next;
}

// Cursor positions change many times a second, so they live outside React state.
function createCursorBus() {
  let list = {};
  const listeners = new Set();
  const set = (next) => {
    list = next;
    listeners.forEach((notify) => notify());
  };
  // Drops cursors that stopped moving, so they disappear without new traffic.
  setInterval(() => {
    const fresh = Object.entries(list).filter(([, c]) => Date.now() - c.at < 6000);
    if (fresh.length !== Object.keys(list).length) set(Object.fromEntries(fresh));
  }, 2000);
  return {
    get: () => list,
    set,
    subscribe: (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}
const cursorBus = createCursorBus();

export function useNode() {
  const [state, setState] = useState(empty);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const docRef = useRef(state.doc);
  const history = useRef({ undo: [], redo: [] });
  const held = useRef(new Map());   // items this user just wrote
  const remoteAt = useRef(new Map()); // when a peer last changed an item
  docRef.current = state.doc;

  useEffect(() => {
    const es = new EventSource('/events');
    const on = (name, fn) => es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
    es.onopen = () => setOnline(true);
    es.onerror = () => setOnline(false);
    on('snapshot', (s) => {
      held.current.forEach((entry) => clearTimeout(entry.timer));
      held.current.clear();
      history.current = { undo: [], redo: [] };
      cursorBus.set({});
      // A node started before the last update may omit newer fields; never let that blank the page.
      setState({ ...empty, ...s, outdated: !s.files });
    });
    on('status', (status) => setState((s) => ({ ...s, status })));
    on('files', (files) => setState((s) => ({ ...s, files })));
    on('transfer', (transfer) => setState((s) => ({ ...s, transfer })));
    on('peers', (peers) => {
      setState((s) => ({ ...s, peers }));
      cursorBus.set(Object.fromEntries(Object.entries(cursorBus.get()).filter(([id]) => peers.some((p) => p.id === id))));
    });
    on('op', (op) => {
      const key = `${op.kind}:${op.id}`;
      const mine = held.current.get(key);
      // Echoes of our own writes come back late and out of date; applying them makes things jump.
      if (mine) mine.last = op;
      else {
        remoteAt.current.set(key, Date.now());
        setState((s) => ({ ...s, doc: applyOps(s.doc, [op]) }));
      }
    });
    on('packet', (p) => setState((s) => ({ ...s, packets: addPacket(s.packets, p) })));
    on('stats', ({ point, totals }) => setState((s) => ({ ...s, totals, series: [...s.series.slice(-59), point] })));
    on('cursor', (c) => cursorBus.set({ ...cursorBus.get(), [c.id]: { ...c, at: Date.now() } }));
    return () => es.close();
  }, []);

  const run = useCallback(async (body) => {
    setError('');
    try {
      return await send(body);
    } catch (e) {
      setError(e.message);
      return null;
    }
  }, []);

  // After 900 ms without a local write, take whatever the host sent last so everyone agrees.
  const hold = useCallback((ops) => {
    for (const { kind, id } of ops) {
      const key = `${kind}:${id}`;
      const entry = held.current.get(key) || {};
      clearTimeout(entry.timer);
      entry.last = null;
      entry.timer = setTimeout(() => {
        held.current.delete(key);
        if (entry.last) setState((s) => ({ ...s, doc: applyOps(s.doc, [entry.last]) }));
      }, 900);
      held.current.set(key, entry);
    }
  }, []);

  const push = useCallback(
    (ops) => {
      hold(ops);
      docRef.current = applyOps(docRef.current, ops);
      setState((s) => ({ ...s, doc: applyOps(s.doc, ops) }));
      run({ cmd: 'ops', ops });
    },
    [run, hold],
  );

  const inverse = (ops) =>
    ops
      .map(({ kind, id }) => {
        const before = docRef.current[kind][id];
        return before ? { action: 'put', kind, id, value: before } : { action: 'del', kind, id };
      })
      .reverse();

  // Undo only reverts this user's own edits.
  // `back` overrides the undo step when the board already changed, e.g. during a drag.
  const edit = useCallback(
    (ops, back) => {
      if (!ops.length) return;
      history.current.undo.push(back || inverse(ops));
      history.current.redo = [];
      push(ops);
    },
    [push],
  );

  const step = useCallback(
    (from, to) => {
      const ops = history.current[from].pop();
      if (!ops) return;
      history.current[to].push(inverse(ops));
      push(ops);
    },
    [push],
  );

  // In-progress changes: sent to the room, not recorded for undo.
  const preview = useCallback(
    (ops) => {
      hold(ops);
      return run({ cmd: 'ops', ops });
    },
    [run, hold],
  );

  const undo = useCallback(() => step('undo', 'redo'), [step]);
  const redo = useCallback(() => step('redo', 'undo'), [step]);

  return { ...state, cursorBus, online, error, setError, run, edit, preview, remoteAt, undo, redo };
}
