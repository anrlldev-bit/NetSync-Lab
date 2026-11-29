import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { ViewportPortal, useReactFlow } from '@xyflow/react';
import { MousePointer2 } from 'lucide-react';
import { send } from './store';

const PEER_COLORS = ['#e5484d', '#0091ff', '#30a46c', '#f76b15', '#8e4ec6', '#00a2c7'];
const EVERY = 33; // ms between cursor datagrams

/**
 * Returns a pointermove handler that shares this user's pointer over UDP.
 * Pointer events are used because the canvas swallows mouse events while an element is dragged.
 */
export function useShareCursor(board) {
  const flow = useReactFlow();
  const state = useRef({ last: 0, timer: 0 });
  return (e) => {
    const { clientX, clientY } = e;
    const emit = () => {
      state.current.last = Date.now();
      const { x, y } = flow.screenToFlowPosition({ x: clientX, y: clientY }, { snapToGrid: false });
      send({ cmd: 'cursor', board, x: Math.round(x), y: Math.round(y) }).catch(() => {});
    };
    clearTimeout(state.current.timer);
    const wait = state.current.last + EVERY - Date.now();
    // The trailing send makes sure the resting position arrives.
    if (wait <= 0) emit();
    else state.current.timer = setTimeout(emit, wait);
  };
}

/** Eases towards the newest position every frame, which hides uneven packet timing. */
function Cursor({ cursor }) {
  const element = useRef();
  const target = useRef(cursor);
  target.current = cursor;
  useLayoutEffect(() => {
    let { x, y } = target.current;
    let before = performance.now();
    let frame = 0;
    const step = (now) => {
      const ease = 1 - Math.exp(-Math.max(0, now - before) / 45);
      before = now;
      x += (target.current.x - x) * ease;
      y += (target.current.y - y) * ease;
      element.current.style.transform = `translate(${x}px, ${y}px)`;
      frame = requestAnimationFrame(step);
    };
    element.current.style.transform = `translate(${x}px, ${y}px)`;
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);

  const color = PEER_COLORS[[...cursor.id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % PEER_COLORS.length];
  return (
    <div ref={element} className="peer-cursor" style={{ color }}>
      <MousePointer2 size={18} fill={color} />
      <span style={{ background: color }}>{cursor.name}</span>
    </div>
  );
}

// Only this component re-renders on cursor traffic, not the whole board.
export function PeerCursors({ bus, board }) {
  const cursors = useSyncExternalStore(bus.subscribe, bus.get);
  return (
    <ViewportPortal>
      {Object.values(cursors)
        .filter((c) => c.board === board && Date.now() - c.at < 6000)
        .map((c) => <Cursor key={c.id} cursor={c} />)}
    </ViewportPortal>
  );
}
