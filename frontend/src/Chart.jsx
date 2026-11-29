import { useState } from 'react';
import { bytes } from './pages';

const W = 600;
const H = 200;
const SERIES = ['UDP', 'TCP'];

/** Curve with flat tangents at every point, so it never dips below zero between samples. */
function curve(points) {
  return points.reduce((path, [x, y], i) => {
    if (!i) return `M${x},${y}`;
    const [px, py] = points[i - 1];
    const mid = (px + x) / 2;
    return `${path} C${mid},${py} ${mid},${y} ${x},${y}`;
  }, '');
}

/** `buckets` is oldest first, `slots` points wide; missing older samples are left empty. */
export default function TrafficChart({ buckets, scale, slots = 30, seconds = 2 }) {
  const [hover, setHover] = useState(null);
  const first = slots - buckets.length;
  const x = (i) => ((first + i) / (slots - 1)) * W;
  const y = (value) => H - (value / scale) * (H - 8);
  const point = hover == null ? null : buckets[hover];
  const left = hover == null ? 0 : (x(hover) / W) * 100;

  const move = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const slot = Math.round(((e.clientX - box.x) / box.width) * (slots - 1)) - first;
    setHover(slot >= 0 && slot < buckets.length ? slot : null);
  };

  return (
    <div className="chart-frame">
      <div className="y-axis" aria-hidden="true">
        <span>{bytes(scale)}/s</span>
        <span>{bytes(scale / 2)}/s</span>
        <span>0</span>
      </div>
      <div className="plot" onPointerMove={move} onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="TCP and UDP bytes per second over the last minute">
          <defs>
            {SERIES.map((p) => (
              <linearGradient key={p} id={`fill-${p}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className={p} stopOpacity=".35" />
                <stop offset="1" className={p} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {[8, (H + 8) / 2, H].map((line) => <line key={line} x1="0" x2={W} y1={line} y2={line} />)}
          {buckets.length > 1 &&
            SERIES.map((p) => {
              const path = curve(buckets.map((b, i) => [x(i), y(b[p])]));
              return (
                <g key={p} className={p}>
                  <path d={`${path} L${W},${H} L${x(0)},${H} Z`} fill={`url(#fill-${p})`} />
                  <path d={path} className="trace" />
                </g>
              );
            })}
        </svg>
        {point && (
          <>
            <i className="guide" style={{ left: `${left}%` }} />
            {SERIES.map((p) => <i key={p} className={`dot ${p}`} style={{ left: `${left}%`, top: `${(y(point[p]) / H) * 100}%` }} />)}
            <div className={`tip ${left > 60 ? 'flip' : ''}`} style={{ left: `${left}%` }}>
              <small>{(buckets.length - 1 - hover) * seconds} s ago</small>
              {['TCP', 'UDP'].map((p) => (
                <div key={p}>
                  <span className={`proto ${p}`}>{p}</span>
                  <b>{bytes(Math.round(point[p]))}/s</b>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="x-axis"><span>60 s ago</span><span>30 s</span><span>now</span></div>
    </div>
  );
}
