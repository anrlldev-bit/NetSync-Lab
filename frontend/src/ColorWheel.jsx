import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const WIDTH = 204;
const HEIGHT = 292;

function hsvToHex([h, s, v]) {
  const channel = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[5, 3, 1].map((n) => channel(n).toString(16).padStart(2, '0')).join('')}`;
}

function hexToHsv(hex) {
  const found = /^#([0-9a-f]{6})$/i.exec(hex || '')?.[1] || 'e8492e';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(found.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  let h = 0;
  if (range) h = max === r ? ((g - b) / range) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [(h * 60 + 360) % 360, max ? range / max : 0, max];
}

/** Round hue and saturation wheel with a brightness slider. A choice is reported when released. */
export default function ColorWheel({ value, label, onPick }) {
  const [open, setOpen] = useState(null); // position of the popover
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const button = useRef();
  const popover = useRef();
  const latest = useRef(hsv);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !popover.current?.contains(e.target) && !button.current.contains(e.target)) setOpen(null);
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', close, true);
    };
  }, [open]);

  const toggle = () => {
    if (open) return setOpen(null);
    const box = button.current.getBoundingClientRect();
    const start = hexToHsv(value);
    latest.current = start;
    setHsv(start);
    // Beside the button, kept fully on screen.
    return setOpen({
      left: Math.max(8, Math.min(box.right + 12, window.innerWidth - WIDTH - 8)),
      top: Math.max(8, Math.min(box.bottom + 12, window.innerHeight - HEIGHT - 8)),
    });
  };

  const change = (next) => {
    latest.current = next;
    setHsv(next);
  };
  const commit = () => onPick(hsvToHex(latest.current));

  const point = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - box.x - box.width / 2;
    const dy = e.clientY - box.y - box.height / 2;
    const hue = (Math.atan2(dx, -dy) * 180) / Math.PI;
    change([(hue + 360) % 360, Math.min(1, Math.hypot(dx, dy) / (box.width / 2)), latest.current[2] || 1]);
  };

  const [h, s, v] = hsv;
  const angle = (h * Math.PI) / 180;

  return (
    <>
      <button ref={button} type="button" className="picker nodrag" aria-label={label} title={label} aria-expanded={!!open} onClick={toggle} />
      {open &&
        createPortal(
          <div ref={popover} className="wheel-pop" style={open} role="dialog" aria-label={label}>
            <div
              className="wheel"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                point(e);
              }}
              onPointerMove={(e) => e.buttons === 1 && point(e)}
              onPointerUp={commit}
            >
              <i className="wheel-shade" style={{ opacity: 1 - v }} />
              <i className="wheel-knob" style={{ left: `${50 + Math.sin(angle) * s * 50}%`, top: `${50 - Math.cos(angle) * s * 50}%`, background: hsvToHex(hsv) }} />
            </div>
            <input
              type="range"
              aria-label="Brightness"
              min="0"
              max="100"
              value={Math.round(v * 100)}
              style={{ '--full': hsvToHex([h, s, 1]) }}
              onChange={(e) => change([h, s, e.target.value / 100])}
              onPointerUp={commit}
              onKeyUp={commit}
            />
            <div className="wheel-value">
              <i style={{ background: hsvToHex(hsv) }} />
              <code>{hsvToHex(hsv).toUpperCase()}</code>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
