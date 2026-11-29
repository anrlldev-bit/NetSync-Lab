import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BaseEdge, ConnectionMode, Handle, NodeResizer, NodeToolbar, Position, ReactFlow, ReactFlowProvider,
  useEdgesState, useInternalNode, useNodesState, useReactFlow, useViewport,
} from '@xyflow/react';
import {
  Circle, Copy, Diamond, Download, Eraser, Maximize, Minus, MousePointer2, Network, Pencil, Plus,
  Redo2, Square, StickyNote, Trash2, Type, Undo2, Wand2,
} from 'lucide-react';
import { PeerCursors, useShareCursor } from './cursors';
import ColorWheel from './ColorWheel';
import { boardSvg, exportBoard, readable, route } from './exportBoard';
import { autoLayout, childPosition, tree } from './layout';
import { uid } from './store';

// Every board element is a "note" item: { type, x, y (centre), text, color, w, h }.
const COLORS = ['#ffe98a', '#bfe3ff', '#c4f0b0', '#ffd2a8', '#b3eef0', '#ffbfd0', '#e8492e', '#ffffff'];
const INK = [null, '#e8492e', '#2f9bf0', '#35a853', '#f08a2c', '#8e4ec6'];
// Boards saved by the earlier mind-map version stored a kind instead of a colour.
const OLD_KINDS = {
  concept: '#ffe98a', question: '#bfe3ff', solution: '#c4f0b0',
  perspective: '#ffd2a8', application: '#b3eef0', challenge: '#ffbfd0',
};
const SIZES = { sticky: [180, 180], rect: [180, 110], ellipse: [150, 150], diamond: [170, 130], text: [220, 48] };

const TOOLS = [
  ['select', 'Select (V)', MousePointer2, 'v'],
  ['idea', 'Mind map idea (M)', Network, 'm'],
  ['sticky', 'Sticky note (N)', StickyNote, 'n'],
  ['text', 'Text (T)', Type, 't'],
  ['rect', 'Rectangle (R)', Square, 'r'],
  ['ellipse', 'Ellipse (O)', Circle, 'o'],
  ['diamond', 'Diamond (D)', Diamond, 'd'],
  ['pen', 'Draw (P)', Pencil, 'p'],
  ['eraser', 'Eraser (E)', Eraser, 'e'],
];

const SIDES = [
  ['t', Position.Top, 0, -1],
  ['r', Position.Right, 1, 0],
  ['b', Position.Bottom, 0, 1],
  ['l', Position.Left, -1, 0],
];

// Keeps the content clear of the floating toolbars.
const FIT = { maxZoom: 1, padding: { top: '72px', right: '48px', bottom: '96px', left: '72px' } };

const put = (kind, id, value) => ({ action: 'put', kind, id, value });
const del = (kind, id) => ({ action: 'del', kind, id });
const typeOf = (note) => note.type || 'idea';
const colorOf = (note) => (note.color?.startsWith('#') ? note.color : OLD_KINDS[note.kind] || null);
const fillOf = (note) => colorOf(note) || (['sticky', 'idea'].includes(typeOf(note)) ? '#ffe98a' : '#ffffff');

function Element({ id, data, selected }) {
  const { note, top, editing, tool, actions } = data;
  const type = typeOf(note);
  const color = colorOf(note);
  const [draft, setDraft] = useState(note.text || '');
  const input = useRef();
  useEffect(() => setDraft(note.text || ''), [note.text, editing]);
  // A new node stays hidden until React Flow has measured it, so keep trying until focus sticks.
  useEffect(() => {
    if (!editing) return undefined;
    let tries = 40;
    const timer = setInterval(() => {
      input.current?.select();
      if (document.activeElement === input.current || !--tries) clearInterval(timer);
    }, 30);
    return () => clearInterval(timer);
  }, [editing]);
  const finish = () => {
    if (draft !== (note.text || '')) actions.change(id, { text: draft });
    actions.done();
  };
  const sized = type !== 'idea';
  const swatches = type === 'draw' || type === 'text' ? INK : COLORS;

  return (
    <>
      <NodeToolbar isVisible={selected && !editing && tool === 'select'} offset={14}>
        <div className="float node-bar">
          {swatches.map((c) => (
            <button
              key={c || 'default'}
              className="swatch"
              aria-label={c ? `Colour ${c}` : 'Default colour'}
              aria-pressed={color === c}
              style={{ background: c || 'var(--text)' }}
              onClick={() => actions.change(id, { color: c, kind: undefined })}
            />
          ))}
          <ColorWheel value={sized && (type === 'draw' || type === 'text') ? color : fillOf(note)} label="Custom colour" onPick={(c) => actions.change(id, { color: c, kind: undefined })} />
          <button className="btn btn-icon" aria-label="Duplicate" title="Duplicate (Ctrl+D)" onClick={() => actions.duplicate(id)}><Copy size={15} /></button>
          <button className="btn btn-icon danger" aria-label="Delete" title="Delete (Del)" onClick={() => actions.remove([id])}><Trash2 size={15} /></button>
        </div>
      </NodeToolbar>
      {sized && (
        <NodeResizer
          isVisible={selected && tool === 'select'}
          minWidth={60}
          minHeight={36}
          onResizeEnd={(_, box) => actions.resize(id, box)}
        />
      )}

      {type === 'draw' ? (
        <svg className="stroke" viewBox={`0 0 ${note.vw} ${note.vh}`} preserveAspectRatio="none">
          <polyline points={note.points} style={{ stroke: color || 'var(--text)' }} />
        </svg>
      ) : (
        <div
          className={`el el-${type} ${top ? 'top' : ''}`}
          style={type === 'text' ? { color: color || 'var(--text)' } : { '--fill': fillOf(note), color: top ? undefined : readable(fillOf(note)) }}
        >
          {(type === 'diamond' || type === 'ellipse') && <i className="shape" />}
          {editing ? (
            <textarea
              ref={input}
              className="nodrag nowheel"
              aria-label="Element text"
              rows={type === 'idea' ? 2 : undefined}
              maxLength={800}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={finish}
              onKeyDown={(e) => {
                // Sticky notes and text boxes take new lines; Esc or clicking away saves.
                if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && type !== 'sticky' && type !== 'text')) {
                  e.preventDefault();
                  e.target.blur();
                }
              }}
            />
          ) : (
            <span>{note.text || (type === 'idea' || type === 'text' ? 'Type something' : '')}</span>
          )}
        </div>
      )}

      {type !== 'draw' &&
        SIDES.map(([side, position, dx, dy]) => (
          <Handle key={side} id={side} type="source" position={position}>
            {selected && !editing && tool === 'select' && (
              <button
                className={`grow grow-${side} nodrag`}
                aria-label="Add connected idea"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.grow(id, dx, dy);
                }}
              >
                <Plus size={13} />
              </button>
            )}
          </Handle>
        ))}
    </>
  );
}

/** Curve between the facing sides of two elements, whichever way they have been dragged. */
function Connector({ id, source, target, selected }) {
  const a = useInternalNode(source);
  const b = useInternalNode(target);
  if (!a?.measured?.width || !b?.measured?.width) return null;
  const mid = (n) => ({
    x: n.internals.positionAbsolute.x + n.measured.width / 2,
    y: n.internals.positionAbsolute.y + n.measured.height / 2,
    w: n.measured.width,
    h: n.measured.height,
  });
  const path = route(mid(a), mid(b));
  return <BaseEdge id={id} path={path} className={selected ? 'connector on' : 'connector'} />;
}

const nodeTypes = { element: Element };
const edgeTypes = { connector: Connector };

/** Freehand stroke as a board element; thinned so it fits the node's size limit per item. */
function strokeElement(flowPoints, color) {
  const step = Math.max(1, flowPoints.length / 280);
  const kept = [];
  for (let i = 0; i < flowPoints.length; i += step) kept.push(flowPoints[Math.floor(i)]);
  kept.push(flowPoints.at(-1));
  const xs = kept.map((p) => p.x);
  const ys = kept.map((p) => p.y);
  const left = Math.min(...xs) - 4;
  const top = Math.min(...ys) - 4;
  const w = Math.max(8, Math.round(Math.max(...xs) - left + 4));
  const h = Math.max(8, Math.round(Math.max(...ys) - top + 4));
  return {
    type: 'draw', x: Math.round(left + w / 2), y: Math.round(top + h / 2), w, h, vw: w, vh: h, color,
    points: kept.map((p) => `${Math.round(p.x - left)},${Math.round(p.y - top)}`).join(' '),
  };
}

function PenLayer({ color, onStroke }) {
  const [points, setPoints] = useState([]);
  const raw = useRef([]);
  const at = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.x, y: e.clientY - box.y, cx: e.clientX, cy: e.clientY };
  };
  const end = () => {
    if (raw.current.length > 1) onStroke(raw.current);
    raw.current = [];
    setPoints([]);
  };
  return (
    <svg
      className="pen-layer"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        raw.current = [at(e)];
        setPoints(raw.current);
      }}
      onPointerMove={(e) => {
        if (!raw.current.length) return;
        const p = at(e);
        const last = raw.current.at(-1);
        if (Math.hypot(p.x - last.x, p.y - last.y) < 3) return;
        raw.current = [...raw.current, p];
        setPoints(raw.current);
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <polyline points={points.map((p) => `${p.x},${p.y}`).join(' ')} style={{ stroke: color || 'var(--text)' }} />
    </svg>
  );
}

function Canvas({ node }) {
  const { doc, edit, preview, remoteAt, undo, redo, cursorBus } = node;
  const notes = doc.note;
  const links = doc.link;
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const share = useShareCursor('workspace');
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [tool, setTool] = useState('select');
  const [ink, setInk] = useState(null);
  const [editing, setEditing] = useState(null);
  const [menu, setMenu] = useState(false);
  const [problem, setProblem] = useState('');

  const shape = useMemo(() => tree(notes, links), [notes, links]);
  const count = Object.keys(notes).length;
  const chosen = nodes.filter((n) => n.selected && notes[n.id]).map((n) => n.id);

  const select = (id) => setNodes((all) => all.map((n) => ({ ...n, selected: n.id === id })));

  const remove = (ids) => {
    const gone = new Set(ids);
    edit([
      ...Object.entries(links).filter(([, l]) => gone.has(l.source) || gone.has(l.target)).map(([id]) => del('link', id)),
      ...ids.map((id) => del('note', id)),
    ]);
  };

  /** Creates an element, optionally connected to `parent`, and opens it for typing. */
  const create = (value, parent, type = true) => {
    const id = uid();
    const ops = [put('note', id, value)];
    if (parent) ops.push(put('link', uid(), { source: parent, target: id }));
    edit(ops);
    if (type) setEditing(id);
    setTimeout(() => select(id), 30);
    return id;
  };

  const blank = (type, at) => {
    const [w, h] = SIZES[type] || [];
    return { type, x: Math.round(at.x), y: Math.round(at.y), text: '', color: null, ...(w ? { w, h } : {}) };
  };

  const actions = {
    done: () => setEditing(null),
    remove,
    change: (id, patch) => notes[id] && edit([put('note', id, { ...notes[id], ...patch })]),
    resize: (id, box) =>
      actions.change(id, {
        w: Math.round(box.width), h: Math.round(box.height),
        x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2),
      }),
    duplicate: (id) => create({ ...notes[id], x: notes[id].x + 28, y: notes[id].y + 28 }, null, false),
    grow: (id, dx, dy) => {
      const from = notes[id];
      const w = from.w || 150;
      const h = from.h || 44;
      const taken = (x, y) => Object.values(notes).some((n) => Math.abs(n.x - x) < 60 && Math.abs(n.y - y) < 40);
      let x = from.x + dx * (w + 90);
      let y = from.y + dy * (h + 70);
      while (taken(x, y)) {
        if (dx) y += h + 24;
        else x += w + 24;
      }
      const copy = { ...from, x: Math.round(x), y: Math.round(y), text: '' };
      create(copy, id);
    },
  };
  const live = useRef(actions);
  live.current = actions;
  // Stable wrapper so nodes never hold a stale copy of the board.
  const stable = useMemo(
    () => Object.fromEntries(Object.keys(live.current).map((k) => [k, (...args) => live.current[k](...args)])),
    [],
  );

  useEffect(() => {
    setNodes((current) => {
      const byId = new Map(current.map((n) => [n.id, n]));
      return Object.entries(notes).map(([id, note]) => {
        const old = byId.get(id);
        const type = typeOf(note);
        // Sized elements are positioned by their corner; ideas grow with their text, so by their centre.
        const sized = type !== 'idea' && note.w;
        return {
          ...old,
          id,
          type: 'element',
          // Glide only for moves made by a peer, never for new or locally edited elements.
          className: `kind-${type}${old?.measured && Date.now() - (remoteAt.current.get(`note:${id}`) || 0) < 300 ? ' glide' : ''}`,
          origin: sized ? [0, 0] : [0.5, 0.5],
          ...(sized ? { width: note.w, height: note.h } : {}),
          position: old?.dragging || old?.resizing ? old.position : sized ? { x: note.x - note.w / 2, y: note.y - note.h / 2 } : { x: note.x, y: note.y },
          data: {
            note,
            top: type === 'idea' && !shape.parent.has(id) && shape.children.get(id).length > 0,
            editing: editing === id,
            tool,
            actions: stable,
          },
        };
      });
    });
  }, [notes, shape, editing, tool, stable, setNodes]);

  useEffect(() => {
    setEdges((current) => {
      const kept = new Set(current.filter((e) => e.selected).map((e) => e.id));
      return Object.entries(links)
        .filter(([, l]) => notes[l.source] && notes[l.target])
        .map(([id, l]) => ({
          id, type: 'connector', source: l.source, target: l.target, sourceHandle: 'r', targetHandle: 'l',
          selected: kept.has(id),
        }));
    });
  }, [links, notes, setEdges]);

  const centre = () => {
    const p = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    return { x: Math.round(p.x), y: Math.round(p.y) };
  };

  const saveAs = async (format) => {
    setMenu(false);
    setProblem('');
    // Ideas size themselves to their text, so take the sizes the canvas measured.
    const items = Object.fromEntries(
      flow.getNodes().filter((n) => notes[n.id]).map((n) => {
        const note = notes[n.id];
        const w = note.w || n.measured?.width || 150;
        const h = note.h || n.measured?.height || 44;
        return [n.id, {
          type: typeOf(note), text: note.text || '', fill: fillOf(note), color: colorOf(note),
          top: typeOf(note) === 'idea' && !shape.parent.has(n.id) && shape.children.get(n.id).length > 0,
          points: note.points, vw: note.vw, vh: note.vh, box: { x: note.x, y: note.y, w, h },
        }];
      }),
    );
    const css = getComputedStyle(document.documentElement);
    const theme = Object.fromEntries(['bg', 'text', 'muted'].map((k) => [k, css.getPropertyValue(`--${k}`).trim()]));
    try {
      await exportBoard(format, boardSvg(items, links, theme));
    } catch (e) {
      setProblem(`Export failed: ${e.message}`);
    }
  };

  const arrange = () => {
    // Only the mind map moves: ideas and anything wired up. Loose stickers and drawings stay put.
    const wired = new Set(Object.values(links).flatMap((l) => [l.source, l.target]));
    const part = Object.fromEntries(Object.entries(notes).filter(([id]) => wired.has(id)));
    edit(Object.entries(autoLayout(part, links)).map(([id, p]) => put('note', id, { ...notes[id], ...p })));
    setTimeout(() => flow.fitView({ ...FIT, duration: 400 }), 80);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, dialog')) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z' && !e.shiftKey) undo();
        else if (key === 'y' || key === 'z') redo();
        else if (key === 'd' && chosen.length === 1) actions.duplicate(chosen[0]);
        else return;
        e.preventDefault();
      } else if (key === 'escape') {
        setTool('select');
        setMenu(false);
        select(null);
      } else if (key === 'tab' && chosen.length === 1 && notes[chosen[0]].type !== 'draw' && !e.target.closest('.rail')) {
        e.preventDefault();
        const from = notes[chosen[0]];
        create({ ...from, ...childPosition(chosen[0], notes, links), text: '' }, chosen[0]);
      } else if (key === 'enter' && chosen.length === 1 && notes[chosen[0]].type !== 'draw' && !e.target.closest('button')) {
        e.preventDefault();
        setEditing(chosen[0]);
      } else {
        const found = TOOLS.find(([, , , shortcut]) => shortcut === key);
        if (found && !e.altKey) setTool(found[0]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Dragging: peers follow along while the mouse is down, and the whole move is one undo step.
  const drag = useRef({ before: [], sent: 0 });
  const moves = (moved) =>
    moved.filter((n) => notes[n.id]).map((n) => {
      const note = notes[n.id];
      const sized = n.origin?.[0] === 0;
      return put('note', n.id, {
        ...note,
        x: Math.round(n.position.x + (sized ? note.w / 2 : 0)),
        y: Math.round(n.position.y + (sized ? note.h / 2 : 0)),
      });
    });
  const startDrag = (_, __, moved) => {
    drag.current = { before: moved.filter((n) => notes[n.id]).map((n) => put('note', n.id, notes[n.id])), sent: 0 };
  };
  const streamDrag = (moved) => {
    if (Date.now() - drag.current.sent < 70) return;
    drag.current.sent = Date.now();
    preview(moves(moved));
  };
  const endDrag = (moved) => {
    if (drag.current.before.length) edit(moves(moved), drag.current.before);
    drag.current.before = [];
  };

  const erasing = tool === 'eraser';
  const placing = !['select', 'pen', 'eraser'].includes(tool);

  return (
    <div
      className={`editor mindmap tool-${placing ? 'place' : tool}`}
      onPointerMove={share}
      onDoubleClick={(e) => {
        if (tool !== 'select' || !e.target.classList.contains('react-flow__pane')) return;
        create(blank('idea', flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })));
      }}
    >
      <div className="canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={FIT}
          minZoom={0.2}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={30}
          zoomOnDoubleClick={false}
          nodesDraggable={tool === 'select'}
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={['Delete', 'Backspace']}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onPaneClick={(e) => {
            setMenu(false);
            if (!placing) return;
            create(blank(tool, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })));
            setTool('select');
          }}
          onNodeClick={(_, n) => erasing && remove([n.id])}
          onEdgeClick={(_, e) => erasing && edit([del('link', e.id)])}
          onNodeDoubleClick={(_, n) => notes[n.id]?.type !== 'draw' && setEditing(n.id)}
          onNodeDragStart={startDrag}
          onNodeDrag={(_, __, moved) => streamDrag(moved)}
          onNodeDragStop={(_, __, moved) => endDrag(moved)}
          onSelectionDragStart={(_, moved) => startDrag(null, null, moved)}
          onSelectionDrag={(_, moved) => streamDrag(moved)}
          onSelectionDragStop={(_, moved) => endDrag(moved)}
          onConnect={({ source, target }) => {
            const exists = Object.values(links).some(
              (l) => (l.source === source && l.target === target) || (l.source === target && l.target === source),
            );
            if (!exists && source !== target) edit([put('link', uid(), { source, target })]);
          }}
          onDelete={(gone) =>
            edit([...gone.edges.map((e) => del('link', e.id)), ...gone.nodes.map((n) => del('note', n.id))])
          }
        >
          <PeerCursors bus={cursorBus} board="workspace" />
        </ReactFlow>
        {tool === 'pen' && (
          <PenLayer
            color={ink}
            onStroke={(points) =>
              create(strokeElement(points.map((p) => flow.screenToFlowPosition({ x: p.cx, y: p.cy })), ink), null, false)
            }
          />
        )}
      </div>

      {!count && (
        <div className="canvas-empty">
          <span className="eyebrow">Blank board</span>
          <h2>Every thought opens a new direction.</h2>
          <p>Pick a tool and click the board, or double click anywhere to start an idea.</p>
          <button
            className="btn btn-primary big"
            onClick={() => create(blank('idea', centre()))}
          >
            <Network size={16} /> Start a mind map
          </button>
        </div>
      )}

      {problem && (
        <div className="float toast" role="alert" onClick={() => setProblem('')}>{problem}</div>
      )}

      <div className="board-title float">
        <b>Team board</b>
        <small>{count} items · {edges.length} links</small>
      </div>

      <div className="board-history float">
        <button className="btn btn-icon" onClick={undo} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
        <button className="btn btn-icon" onClick={redo} aria-label="Redo" title="Redo (Ctrl+Y)"><Redo2 size={16} /></button>
        <button className="btn btn-primary" disabled={!count} aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Download size={14} /> Export
        </button>
        {menu && (
          <div className="float menu">
            {[['png', 'PNG image'], ['jpg', 'JPG image'], ['svg', 'SVG vector'], ['pdf', 'PDF document']].map(([format, label]) => (
              <button key={format} className="btn" onClick={() => saveAs(format)}>{label}</button>
            ))}
          </div>
        )}
      </div>

      <div className="palette float" role="toolbar" aria-label="Board tools">
        {TOOLS.map(([key, label, Icon]) => (
          <button key={key} className={`btn btn-icon ${tool === key ? 'on' : ''}`} aria-label={label} aria-pressed={tool === key} data-tip={label} onClick={() => setTool(key)}>
            <Icon size={17} />
          </button>
        ))}
        <hr />
        <button className="btn btn-icon" aria-label="Tidy mind map" data-tip="Tidy mind map" disabled={!edges.length} onClick={arrange}>
          <Wand2 size={17} />
        </button>
        {tool === 'pen' && (
          <div className="float flyout" aria-label="Pen colour">
            {INK.map((c) => (
              <button key={c || 'default'} className="swatch" aria-label={c ? `Pen ${c}` : 'Default pen'} aria-pressed={ink === c} style={{ background: c || 'var(--text)' }} onClick={() => setInk(c)} />
            ))}
            <ColorWheel value={ink} label="Custom pen colour" onPick={setInk} />
          </div>
        )}
      </div>

      <div className="zoom float">
        <button className="btn btn-icon" aria-label="Fit to view" onClick={() => flow.fitView({ ...FIT, duration: 300 })}><Maximize size={15} /></button>
        <button className="btn btn-icon" aria-label="Zoom out" onClick={() => flow.zoomOut({ duration: 150 })}><Minus size={15} /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button className="btn btn-icon" aria-label="Zoom in" onClick={() => flow.zoomIn({ duration: 150 })}><Plus size={15} /></button>
      </div>
    </div>
  );
}

export default function Mindmap({ node }) {
  return (
    <ReactFlowProvider>
      <Canvas node={node} />
    </ReactFlowProvider>
  );
}
