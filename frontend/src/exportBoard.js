// Draws the board as SVG from its data, then derives PNG, JPG and PDF from that one drawing.
import { Position, getBezierPath } from '@xyflow/react';

const FONT = "'Segoe UI', Arial, sans-serif";
const PAD = 48;

const escape = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Dark text on light fills, white text on dark ones. */
export function readable(fill) {
  const hex = /^#([0-9a-f]{6})$/i.exec(fill || '')?.[1];
  if (!hex) return '#18181b';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#18181b' : '#ffffff';
}

/** Curve between the facing sides of two boxes given as centre plus size. */
export function route(s, t) {
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  const flat = Math.abs(dx) * (s.h + t.h) >= Math.abs(dy) * (s.w + t.w);
  const sx = Math.sign(dx) || 1;
  const sy = Math.sign(dy) || 1;
  return getBezierPath({
    sourceX: flat ? s.x + (sx * s.w) / 2 : s.x,
    sourceY: flat ? s.y : s.y + (sy * s.h) / 2,
    sourcePosition: flat ? (sx > 0 ? Position.Right : Position.Left) : sy > 0 ? Position.Bottom : Position.Top,
    targetX: flat ? t.x - (sx * t.w) / 2 : t.x,
    targetY: flat ? t.y : t.y - (sy * t.h) / 2,
    targetPosition: flat ? (sx > 0 ? Position.Left : Position.Right) : sy > 0 ? Position.Top : Position.Bottom,
  })[0];
}

function wrap(text, width, font) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = font;
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const ch of word) {
        if (ctx.measureText(line + ch).width > width && line) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

function label(text, box, { size, weight, color, top }) {
  if (!text) return '';
  const lines = wrap(text, Math.max(30, box.w - 20), `${weight} ${size}px ${FONT}`);
  const line = size * 1.35;
  const start = top ? box.y - box.h / 2 + 16 + size * 0.8 : box.y - ((lines.length - 1) * line) / 2 + size * 0.35;
  return `<text text-anchor="middle" font-family="${escape(FONT)}" font-size="${size}" font-weight="${weight}" fill="${escape(color)}">${lines
    .map((l, i) => `<tspan x="${box.x}" y="${start + i * line}">${escape(l)}</tspan>`)
    .join('')}</text>`;
}

function shape(item, box, theme) {
  const { type, text, fill, color, top, points, vw, vh } = item;
  const left = box.x - box.w / 2;
  const up = box.y - box.h / 2;
  const rect = (extra) => `<rect x="${left}" y="${up}" width="${box.w}" height="${box.h}" ${extra}/>`;
  const words = (o) => label(text, box, { size: 14, weight: 600, color: readable(fill), ...o });
  const outline = `fill="${escape(fill)}" stroke="#000" stroke-opacity=".55" stroke-width="2"`;
  if (type === 'draw') {
    const safe = String(points).replace(/[^0-9,. -]/g, '');
    return `<polyline points="${safe}" transform="translate(${left} ${up}) scale(${box.w / vw} ${box.h / vh})" fill="none" stroke="${escape(color || theme.text)}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
  }
  if (type === 'text') return words({ size: 20, weight: 700, color: color || theme.text });
  if (type === 'sticky') return rect(`fill="${escape(fill)}"`) + words({ size: 15, top: true });
  if (type === 'rect') return rect(`rx="8" ${outline}`) + words({});
  if (type === 'ellipse') return `<ellipse cx="${box.x}" cy="${box.y}" rx="${box.w / 2}" ry="${box.h / 2}" ${outline}/>` + words({});
  if (type === 'diamond')
    return `<polygon points="${box.x},${up} ${left + box.w},${box.y} ${box.x},${up + box.h} ${left},${box.y}" ${outline}/>` + words({});
  if (top) return rect('rx="14" fill="#e8492e"') + words({ size: 17, weight: 800, color: '#ffffff' });
  return rect(`rx="10" fill="${escape(fill)}"`) + words({});
}

/** `items` maps id to {type, text, fill, color, top, box: {x, y, w, h}}. */
export function boardSvg(items, links, theme) {
  const all = Object.values(items);
  const left = Math.min(...all.map((i) => i.box.x - i.box.w / 2)) - PAD;
  const top = Math.min(...all.map((i) => i.box.y - i.box.h / 2)) - PAD;
  const width = Math.ceil(Math.max(...all.map((i) => i.box.x + i.box.w / 2)) + PAD - left);
  const height = Math.ceil(Math.max(...all.map((i) => i.box.y + i.box.h / 2)) + PAD - top);
  const cables = Object.values(links)
    .filter((l) => items[l.source] && items[l.target])
    .map((l) => `<path d="${route(items[l.source].box, items[l.target].box)}" fill="none" stroke="${escape(theme.muted)}" stroke-width="1.8"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}"><rect x="${left}" y="${top}" width="${width}" height="${height}" fill="${escape(theme.bg)}"/>${cables.join('')}${all.map((i) => shape(i, i.box, theme)).join('')}</svg>`;
  return { svg, width, height };
}

function save(name, blob) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function raster({ svg, width, height }, mime) {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const scale = Math.min(2, 8000 / Math.max(width, height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(width * scale), height: Math.round(height * scale) });
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((done) => canvas.toBlob(done, mime, 0.95));
  if (!blob) throw new Error('The board is too large to export as an image');
  return { blob, width: canvas.width, height: canvas.height };
}

/** One page holding the JPEG, sized to the board. */
export function pdfFromJpeg(jpeg, pixelWidth, pixelHeight, width, height) {
  const w = Math.round(width * 0.75);
  const h = Math.round(height * 0.75);
  const encode = (s) => new TextEncoder().encode(s);
  const parts = [encode('%PDF-1.4\n')];
  const offsets = [];
  let length = parts[0].length;
  const push = (chunk) => {
    parts.push(chunk);
    length += chunk.length;
  };
  const object = (body, stream) => {
    offsets.push(length);
    push(encode(`${offsets.length} 0 obj\n${body}\n`));
    if (stream) {
      push(encode('stream\n'));
      push(stream);
      push(encode('\nendstream\n'));
    }
    push(encode('endobj\n'));
  };
  const draw = encode(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`);
  object(`<< /Length ${draw.length} >>`, draw);
  object(
    `<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
    jpeg,
  );
  const xref = length;
  push(encode(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`));
  push(encode(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Blob(parts, { type: 'application/pdf' });
}

export async function exportBoard(format, drawing) {
  const name = `team-board.${format}`;
  if (format === 'svg') return save(name, new Blob([drawing.svg], { type: 'image/svg+xml' }));
  if (format === 'png') return save(name, (await raster(drawing, 'image/png')).blob);
  const jpeg = await raster(drawing, 'image/jpeg');
  if (format === 'jpg') return save(name, jpeg.blob);
  const bytes = new Uint8Array(await jpeg.blob.arrayBuffer());
  return save(name, pdfFromJpeg(bytes, jpeg.width, jpeg.height, drawing.width, drawing.height));
}
