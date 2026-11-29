// Saturday, 28 November 2026 — World News Illustrated Broadsheet
// Pure Node 22 standard-library renderer (zero external dependencies, deterministic output)

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const WIDTH = 1024;
const HEIGHT = 1024;

type RGBA = readonly [number, number, number, number];

interface GradientStop {
  readonly offset: number;
  readonly color: RGBA;
}

type Paint =
  | { readonly kind: 'solid'; readonly color: RGBA }
  | { readonly kind: 'linear'; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number; readonly stops: readonly GradientStop[] }
  | { readonly kind: 'radial'; readonly cx: number; readonly cy: number; readonly r: number; readonly stops: readonly GradientStop[] };

type PathCmd =
  | { readonly op: 'M'; readonly x: number; readonly y: number }
  | { readonly op: 'L'; readonly x: number; readonly y: number }
  | { readonly op: 'Q'; readonly cx: number; readonly cy: number; readonly x: number; readonly y: number }
  | { readonly op: 'C'; readonly cx1: number; readonly cy1: number; readonly cx2: number; readonly cy2: number; readonly x: number; readonly y: number }
  | { readonly op: 'Z' };

interface PolyEdge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dir: number;
}

interface ClipBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
}

function hex(code: string, alpha = 255): RGBA {
  const clean = code.startsWith('#') ? code.slice(1) : code;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : alpha;
  return [r, g, b, a];
}

function solid(color: RGBA): Paint {
  return { kind: 'solid', color };
}

function linGrad(x0: number, y0: number, x1: number, y1: number, stops: readonly [number, RGBA][]): Paint {
  return { kind: 'linear', x0, y0, x1, y1, stops: stops.map(([offset, color]) => ({ offset, color })) };
}

function radGrad(cx: number, cy: number, r: number, stops: readonly [number, RGBA][]): Paint {
  return { kind: 'radial', cx, cy, r, stops: stops.map(([offset, color]) => ({ offset, color })) };
}

function sampleStops(stops: readonly GradientStop[], tRaw: number): RGBA {
  const t = clamp01(tRaw);
  if (t <= stops[0]!.offset) return stops[0]!.color;
  const last = stops[stops.length - 1]!;
  if (t >= last.offset) return last.color;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const u = span <= 1e-6 ? 0 : (t - a.offset) / span;
      return [
        a.color[0] + (b.color[0] - a.color[0]) * u,
        a.color[1] + (b.color[1] - a.color[1]) * u,
        a.color[2] + (b.color[2] - a.color[2]) * u,
        a.color[3] + (b.color[3] - a.color[3]) * u,
      ];
    }
  }
  return last.color;
}

function samplePaint(paint: Paint, x: number, y: number): RGBA {
  if (paint.kind === 'solid') return paint.color;
  if (paint.kind === 'linear') {
    const dx = paint.x1 - paint.x0;
    const dy = paint.y1 - paint.y0;
    const len2 = dx * dx + dy * dy;
    const t = len2 < 1e-6 ? 0 : ((x - paint.x0) * dx + (y - paint.y0) * dy) / len2;
    return sampleStops(paint.stops, t);
  }
  const dx = x - paint.cx;
  const dy = y - paint.cy;
  const t = paint.r < 1e-6 ? 0 : Math.sqrt(dx * dx + dy * dy) / paint.r;
  return sampleStops(paint.stops, t);
}

class PathBuilder {
  readonly cmds: PathCmd[] = [];

  moveTo(x: number, y: number): this {
    this.cmds.push({ op: 'M', x, y });
    return this;
  }

  lineTo(x: number, y: number): this {
    this.cmds.push({ op: 'L', x, y });
    return this;
  }

  quadTo(cx: number, cy: number, x: number, y: number): this {
    this.cmds.push({ op: 'Q', cx, cy, x, y });
    return this;
  }

  cubicTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): this {
    this.cmds.push({ op: 'C', cx1, cy1, cx2, cy2, x, y });
    return this;
  }

  close(): this {
    this.cmds.push({ op: 'Z' });
    return this;
  }

  rect(x: number, y: number, w: number, h: number): this {
    return this.moveTo(x, y).lineTo(x + w, y).lineTo(x + w, y + h).lineTo(x, y + h).close();
  }

  roundRect(x: number, y: number, w: number, h: number, rRaw: number): this {
    const r = Math.max(0, Math.min(rRaw, w * 0.5, h * 0.5));
    if (r <= 0.01) return this.rect(x, y, w, h);
    const k = r * 0.5522847498;
    return this.moveTo(x + r, y)
      .lineTo(x + w - r, y)
      .cubicTo(x + w - r + k, y, x + w, y + r - k, x + w, y + r)
      .lineTo(x + w, y + h - r)
      .cubicTo(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h)
      .lineTo(x + r, y + h)
      .cubicTo(x + r - k, y + h, x, y + h - r + k, x, y + h - r)
      .lineTo(x, y + r)
      .cubicTo(x, y + r - k, x + r - k, y, x + r, y)
      .close();
  }

  ellipse(cx: number, cy: number, rx: number, ry: number): this {
    const kx = rx * 0.5522847498;
    const ky = ry * 0.5522847498;
    return this.moveTo(cx + rx, cy)
      .cubicTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry)
      .cubicTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy)
      .cubicTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry)
      .cubicTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy)
      .close();
  }

  circle(cx: number, cy: number, r: number): this {
    return this.ellipse(cx, cy, r, r);
  }

  polygon(pts: readonly [number, number][], closed = true): this {
    if (pts.length === 0) return this;
    this.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length; i++) this.lineTo(pts[i]![0], pts[i]![1]);
    if (closed) this.close();
    return this;
  }

  arc(cx: number, cy: number, rx: number, ry: number, startRad: number, endRad: number, move = true): this {
    const total = endRad - startRad;
    const segs = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI * 0.25)));
    const dt = total / segs;
    const k = (4 / 3) * Math.tan(dt / 4);
    let a = startRad;
    const x0 = cx + rx * Math.cos(a);
    const y0 = cy + ry * Math.sin(a);
    if (move) this.moveTo(x0, y0);
    else this.lineTo(x0, y0);
    for (let i = 0; i < segs; i++) {
      const a1 = a + dt;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ca1 = Math.cos(a1);
      const sa1 = Math.sin(a1);
      this.cubicTo(
        cx + rx * (ca - k * sa),
        cy + ry * (sa + k * ca),
        cx + rx * (ca1 + k * sa1),
        cy + ry * (sa1 - k * ca1),
        cx + rx * ca1,
        cy + ry * sa1,
      );
      a = a1;
    }
    return this;
  }
}

function flattenSubpaths(cmds: readonly PathCmd[], sx = 1, sy = 1, tx = 0, ty = 0, skew = 0): [number, number][][] {
  const subpaths: [number, number][][] = [];
  let cur: [number, number][] = [];
  let px = 0;
  let py = 0;
  let mx = 0;
  let my = 0;

  const mapPt = (x: number, y: number): [number, number] => [x * sx + y * skew + tx, y * sy + ty];

  const pushPt = (x: number, y: number): void => {
    const pt = mapPt(x, y);
    const prev = cur[cur.length - 1];
    if (!prev || Math.abs(prev[0] - pt[0]) > 1e-4 || Math.abs(prev[1] - pt[1]) > 1e-4) {
      cur.push(pt);
    }
  };

  for (const cmd of cmds) {
    if (cmd.op === 'M') {
      if (cur.length > 0) subpaths.push(cur);
      cur = [];
      px = cmd.x;
      py = cmd.y;
      mx = px;
      my = py;
      pushPt(px, py);
    } else if (cmd.op === 'L') {
      px = cmd.x;
      py = cmd.y;
      pushPt(px, py);
    } else if (cmd.op === 'Q') {
      const x0 = px;
      const y0 = py;
      const dist = Math.hypot(cmd.cx - x0, cmd.cy - y0) + Math.hypot(cmd.x - cmd.cx, cmd.y - cmd.cy);
      const steps = Math.max(4, Math.min(36, Math.ceil(dist * Math.max(sx, sy) * 0.45)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        pushPt(mt * mt * x0 + 2 * mt * t * cmd.cx + t * t * cmd.x, mt * mt * y0 + 2 * mt * t * cmd.cy + t * t * cmd.y);
      }
      px = cmd.x;
      py = cmd.y;
    } else if (cmd.op === 'C') {
      const x0 = px;
      const y0 = py;
      const dist =
        Math.hypot(cmd.cx1 - x0, cmd.cy1 - y0) +
        Math.hypot(cmd.cx2 - cmd.cx1, cmd.cy2 - cmd.cy1) +
        Math.hypot(cmd.x - cmd.cx2, cmd.y - cmd.cy2);
      const steps = Math.max(6, Math.min(48, Math.ceil(dist * Math.max(sx, sy) * 0.45)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const mt2 = mt * mt;
        const t2 = t * t;
        pushPt(
          mt2 * mt * x0 + 3 * mt2 * t * cmd.cx1 + 3 * mt * t2 * cmd.cx2 + t2 * t * cmd.x,
          mt2 * mt * y0 + 3 * mt2 * t * cmd.cy1 + 3 * mt * t2 * cmd.cy2 + t2 * t * cmd.y,
        );
      }
      px = cmd.x;
      py = cmd.y;
    } else if (cmd.op === 'Z') {
      if (cur.length > 0) {
        pushPt(mx, my);
        subpaths.push(cur);
      }
      cur = [];
      px = mx;
      py = my;
    }
  }
  if (cur.length > 0) subpaths.push(cur);
  return subpaths;
}

class Canvas2D {
  readonly width: number;
  readonly height: number;
  readonly buf: Uint8Array;
  private clipStack: ClipBox[] = [];

  constructor(width: number, height: number, bg: RGBA) {
    this.width = width;
    this.height = height;
    this.buf = new Uint8Array(width * height * 4);
    for (let i = 0; i < this.buf.length; i += 4) {
      this.buf[i] = bg[0];
      this.buf[i + 1] = bg[1];
      this.buf[i + 2] = bg[2];
      this.buf[i + 3] = 255;
    }
  }

  private currentClip(): ClipBox {
    if (this.clipStack.length === 0) return { x0: 0, y0: 0, x1: this.width, y1: this.height };
    return this.clipStack[this.clipStack.length - 1]!;
  }

  pushClip(x: number, y: number, w: number, h: number): void {
    const prev = this.currentClip();
    this.clipStack.push({
      x0: Math.max(prev.x0, Math.floor(x)),
      y0: Math.max(prev.y0, Math.floor(y)),
      x1: Math.min(prev.x1, Math.ceil(x + w)),
      y1: Math.min(prev.y1, Math.ceil(y + h)),
    });
  }

  popClip(): void {
    if (this.clipStack.length > 0) this.clipStack.pop();
  }

  blendPixel(idx: number, r: number, g: number, b: number, alpha01: number): void {
    if (alpha01 <= 0) return;
    if (alpha01 >= 0.999) {
      this.buf[idx] = clampByte(r);
      this.buf[idx + 1] = clampByte(g);
      this.buf[idx + 2] = clampByte(b);
      return;
    }
    const inv = 1 - alpha01;
    this.buf[idx] = clampByte(this.buf[idx]! * inv + r * alpha01);
    this.buf[idx + 1] = clampByte(this.buf[idx + 1]! * inv + g * alpha01);
    this.buf[idx + 2] = clampByte(this.buf[idx + 2]! * inv + b * alpha01);
  }

  fillRect(x: number, y: number, w: number, h: number, paint: Paint): void {
    const clip = this.currentClip();
    const x0 = Math.max(clip.x0, Math.floor(x));
    const y0 = Math.max(clip.y0, Math.floor(y));
    const x1 = Math.min(clip.x1, Math.ceil(x + w));
    const y1 = Math.min(clip.y1, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      const cy = py + 0.5;
      const covY = Math.min(py + 1, y + h) - Math.max(py, y);
      if (covY <= 0) continue;
      for (let px = x0; px < x1; px++) {
        const covX = Math.min(px + 1, x + w) - Math.max(px, x);
        if (covX <= 0) continue;
        const c = samplePaint(paint, px + 0.5, cy);
        this.blendPixel((py * this.width + px) * 4, c[0], c[1], c[2], (c[3] / 255) * covX * covY);
      }
    }
  }

  fillPath(path: PathBuilder, paint: Paint, ssaa = 4): void {
    const subpaths = flattenSubpaths(path.cmds);
    this.fillSubpaths(subpaths, paint, ssaa);
  }

  fillSubpaths(subpaths: readonly [number, number][][], paint: Paint, ssaa = 4): void {
    const edges: PolyEdge[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const poly of subpaths) {
      if (poly.length < 3) continue;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        if (a[0] < minX) minX = a[0];
        if (a[0] > maxX) maxX = a[0];
        if (a[1] < minY) minY = a[1];
        if (a[1] > maxY) maxY = a[1];
        if (Math.abs(a[1] - b[1]) < 1e-6) continue;
        if (a[1] < b[1]) {
          edges.push({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], dir: 1 });
        } else {
          edges.push({ x0: b[0], y0: b[1], x1: a[0], y1: a[1], dir: -1 });
        }
      }
    }
    if (edges.length === 0) return;

    const clip = this.currentClip();
    const px0 = Math.max(clip.x0, Math.floor(minX));
    const py0 = Math.max(clip.y0, Math.floor(minY));
    const px1 = Math.min(clip.x1, Math.ceil(maxX));
    const py1 = Math.min(clip.y1, Math.ceil(maxY));
    if (px0 >= px1 || py0 >= py1) return;

    const spanW = px1 - px0;
    const covRow = new Float32Array(spanW);
    const invSS = 1 / (ssaa * ssaa);
    const xs: { x: number; dir: number }[] = [];

    for (let py = py0; py < py1; py++) {
      covRow.fill(0);
      for (let sy = 0; sy < ssaa; sy++) {
        const scanY = py + (sy + 0.5) / ssaa;
        xs.length = 0;
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i]!;
          if (scanY >= e.y0 && scanY < e.y1) {
            const x = e.x0 + ((scanY - e.y0) / (e.y1 - e.y0)) * (e.x1 - e.x0);
            xs.push({ x, dir: e.dir });
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a.x - b.x);
        let wind = 0;
        let startX = 0;
        for (let i = 0; i < xs.length; i++) {
          const item = xs[i]!;
          const prevWind = wind;
          wind += item.dir;
          if (prevWind === 0 && wind !== 0) {
            startX = item.x;
          } else if (prevWind !== 0 && wind === 0) {
            const endX = item.x;
            if (endX <= px0 || startX >= px1) continue;
            const cStart = Math.max(px0, Math.floor(startX));
            const cEnd = Math.min(px1 - 1, Math.floor(endX));
            for (let px = cStart; px <= cEnd; px++) {
              const s = Math.max(startX, px);
              const e = Math.min(endX, px + 1);
              if (e > s) covRow[px - px0] += e - s;
            }
          }
        }
      }

      const rowOff = py * this.width;
      const cy = py + 0.5;
      for (let i = 0; i < spanW; i++) {
        const cov = covRow[i]! * (1 / ssaa);
        if (cov <= 0.002) continue;
        const px = px0 + i;
        const c = samplePaint(paint, px + 0.5, cy);
        this.blendPixel((rowOff + px) * 4, c[0], c[1], c[2], (c[3] / 255) * Math.min(1, cov));
      }
      void invSS;
    }
  }

  strokePolyline(pts: readonly [number, number][], width: number, color: RGBA, dashed?: readonly [number, number]): void {
    if (pts.length < 2) return;
    const clip = this.currentClip();
    const half = width * 0.5;
    const aa = 0.75;
    const segs: [number, number, number, number, number, number][] = [];
    let cum = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i]![0];
      const y0 = pts[i]![1];
      const x1 = pts[i + 1]![0];
      const y1 = pts[i + 1]![1];
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len > 1e-5) {
        segs.push([x0, y0, x1, y1, len, cum]);
        cum += len;
      }
    }
    if (segs.length === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const pad = half + 1.5;
    const bx0 = Math.max(clip.x0, Math.floor(minX - pad));
    const by0 = Math.max(clip.y0, Math.floor(minY - pad));
    const bx1 = Math.min(clip.x1, Math.ceil(maxX + pad));
    const by1 = Math.min(clip.y1, Math.ceil(maxY + pad));
    const baseAlpha = color[3] / 255;

    for (let py = by0; py < by1; py++) {
      const cy = py + 0.5;
      const rowOff = py * this.width;
      for (let px = bx0; px < bx1; px++) {
        const cx = px + 0.5;
        let bestD = Infinity;
        for (let s = 0; s < segs.length; s++) {
          const [x0, y0, x1, y1, len, startDist] = segs[s]!;
          const vx = x1 - x0;
          const vy = y1 - y0;
          const t = clamp01(((cx - x0) * vx + (cy - y0) * vy) / (len * len));
          if (dashed) {
            const period = dashed[0] + dashed[1];
            const pos = (startDist + t * len) % period;
            if (pos > dashed[0]) continue;
          }
          const nx = x0 + t * vx;
          const ny = y0 + t * vy;
          const d = Math.hypot(cx - nx, cy - ny);
          if (d < bestD) bestD = d;
        }
        if (bestD < half + aa) {
          const cov = bestD <= half - aa ? 1 : clamp01((half + aa - bestD) / (2 * aa));
          this.blendPixel((rowOff + px) * 4, color[0], color[1], color[2], baseAlpha * cov);
        }
      }
    }
  }

  strokePath(path: PathBuilder, width: number, color: RGBA, dashed?: readonly [number, number]): void {
    const subpaths = flattenSubpaths(path.cmds);
    for (const sub of subpaths) {
      this.strokePolyline(sub, width, color, dashed);
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, width: number, color: RGBA, dashed?: readonly [number, number]): void {
    this.strokePolyline([[x0, y0], [x1, y1]], width, color, dashed);
  }

  fillRoundRect(x: number, y: number, w: number, h: number, r: number, paint: Paint): void {
    const p = new PathBuilder().roundRect(x, y, w, h, r);
    this.fillPath(p, paint, 4);
  }

  strokeRoundRect(x: number, y: number, w: number, h: number, r: number, width: number, color: RGBA): void {
    const p = new PathBuilder().roundRect(x, y, w, h, r);
    this.strokePath(p, width, color);
  }

  fillCircle(cx: number, cy: number, r: number, paint: Paint): void {
    if (paint.kind === 'solid') {
      const clip = this.currentClip();
      const bx0 = Math.max(clip.x0, Math.floor(cx - r - 1));
      const by0 = Math.max(clip.y0, Math.floor(cy - r - 1));
      const bx1 = Math.min(clip.x1, Math.ceil(cx + r + 1));
      const by1 = Math.min(clip.y1, Math.ceil(cy + r + 1));
      const c = paint.color;
      const a0 = c[3] / 255;
      for (let py = by0; py < by1; py++) {
        const dy = py + 0.5 - cy;
        const rowOff = py * this.width;
        for (let px = bx0; px < bx1; px++) {
          const dx = px + 0.5 - cx;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < r + 0.75) {
            const cov = d <= r - 0.75 ? 1 : clamp01((r + 0.75 - d) / 1.5);
            this.blendPixel((rowOff + px) * 4, c[0], c[1], c[2], a0 * cov);
          }
        }
      }
      return;
    }
    this.fillPath(new PathBuilder().circle(cx, cy, r), paint, 4);
  }
}

// ---------- Vector Typography Engine (100% Procedural Geometric Sans & Editorial Serif) ----------

interface GlyphDef {
  readonly adv: number;
  readonly draw: (p: PathBuilder, w: number, bold: boolean, serif: boolean) => void;
}

function addEllipticalArcStroke(
  p: PathBuilder,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  swx: number,
  swy: number,
  a0: number,
  a1: number,
): void {
  const steps = 16;
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  const irx = Math.max(1, rx - swx);
  const iry = Math.max(1, ry - swy);
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outer.push([cx + rx * ca, cy + ry * sa]);
    inner.push([cx + irx * ca, cy + iry * sa]);
  }
  p.moveTo(outer[0]![0], outer[0]![1]);
  for (let i = 1; i < outer.length; i++) p.lineTo(outer[i]![0], outer[i]![1]);
  for (let i = inner.length - 1; i >= 0; i--) p.lineTo(inner[i]![0], inner[i]![1]);
  p.close();
}

function addBezierRibbon(
  p: PathBuilder,
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x1: number,
  y1: number,
  wStart: number,
  wEnd = wStart,
): void {
  const steps = 18;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    pts.push([
      mt2 * mt * x0 + 3 * mt2 * t * cx1 + 3 * mt * t2 * cx2 + t2 * t * x1,
      mt2 * mt * y0 + 3 * mt2 * t * cy1 + 3 * mt * t2 * cy2 + t2 * t * y1,
    ]);
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(pts.length - 1, i + 1)]!;
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const hw = (wStart + (wEnd - wStart) * (i / steps)) * 0.5;
    const nx = (dy / len) * hw;
    const ny = (-dx / len) * hw;
    const cur = pts[i]!;
    left.push([cur[0] + nx, cur[1] + ny]);
    right.push([cur[0] - nx, cur[1] - ny]);
  }
  p.moveTo(left[0]![0], left[0]![1]);
  for (let i = 1; i < left.length; i++) p.lineTo(left[i]![0], left[i]![1]);
  for (let i = right.length - 1; i >= 0; i--) p.lineTo(right[i]![0], right[i]![1]);
  p.close();
}

function addThickSegment(p: PathBuilder, x0: number, y0: number, x1: number, y1: number, w: number): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;
  const nx = (dy / len) * (w * 0.5);
  const ny = (-dx / len) * (w * 0.5);
  p.polygon([
    [x0 + nx, y0 + ny],
    [x1 + nx, y1 + ny],
    [x1 - nx, y1 - ny],
    [x0 - nx, y0 - ny],
  ]);
}

function addSerifV(p: PathBuilder, x: number, y0: number, y1: number, w: number, serif: boolean, topPad = 4, botPad = 4): void {
  p.rect(x, y0, w, y1 - y0);
  if (serif) {
    const sh = Math.max(2.6, w * 0.24);
    if (topPad > 0) {
      p.polygon([
        [x - topPad, y0],
        [x + w + topPad, y0],
        [x + w + topPad, y0 + sh * 0.55],
        [x + w + topPad * 0.25, y0 + sh * 1.4],
        [x - topPad * 0.25, y0 + sh * 1.4],
        [x - topPad, y0 + sh * 0.55],
      ]);
    }
    if (botPad > 0) {
      p.polygon([
        [x - botPad * 0.25, y1 - sh * 1.4],
        [x + w + botPad * 0.25, y1 - sh * 1.4],
        [x + w + botPad, y1 - sh * 0.55],
        [x + w + botPad, y1],
        [x - botPad, y1],
        [x - botPad, y1 - sh * 0.55],
      ]);
    }
  }
}

function addCrossbar(p: PathBuilder, x0: number, x1: number, y: number, h: number): void {
  p.rect(x0, y, x1 - x0, h);
}

// Normalized coordinate space: cap top = 8, x-height top = 29, baseline = 78, descender = 95
const CAP_T = 8;
const X_T = 29;
const BASE = 78;
const DESC = 95;

const GLYPHS: Record<string, GlyphDef> = {
  ' ': { adv: 28, draw: () => {} },
  '.': {
    adv: 20,
    draw: (p, w) => {
      const r = Math.min(w * 0.58, 6.2);
      p.circle(10, BASE - r + 0.5, r);
    },
  },
  ',': {
    adv: 21,
    draw: (p, w) => {
      const r = Math.min(w * 0.56, 5.8);
      p.circle(10.5, BASE - r, r);
      p.polygon([[13.5, BASE - r], [15.5, BASE - 1], [10, BASE + 11], [6, BASE + 10], [9.5, BASE - 1]]);
    },
  },
  ':': {
    adv: 25,
    draw: (p, w) => {
      const r = Math.min(w * 0.6, 6);
      p.circle(12.5, X_T + 10, r);
      p.circle(12.5, BASE - r, r);
    },
  },
  ';': {
    adv: 26,
    draw: (p, w) => {
      const r = Math.min(w * 0.58, 6);
      p.circle(13, X_T + 10, r);
      p.circle(13, BASE - r, r);
      p.polygon([[13 + r * 0.8, BASE - r], [13, BASE + 10], [8, BASE + 10], [11, BASE - 1]]);
    },
  },
  '!': {
    adv: 26,
    draw: (p, w) => {
      const r = Math.min(w * 0.58, 6);
      p.polygon([[13 - w * 0.52, CAP_T], [13 + w * 0.52, CAP_T], [13 + w * 0.34, BASE - 18], [13 - w * 0.34, BASE - 18]]);
      p.circle(13, BASE - r, r);
    },
  },
  '?': {
    adv: 48,
    draw: (p, w) => {
      const h = w * 0.86;
      addEllipticalArcStroke(p, 24, 24, 18, 17, w * 0.95, h, Math.PI * 0.92, Math.PI * 2.28);
      p.polygon([[24 + 8, 39], [24 + 14, 39], [24 + w * 0.45, 58], [24 - w * 0.45, 58]]);
      p.circle(24, BASE - w * 0.55, w * 0.58);
    },
  },
  '-': { adv: 32, draw: (p, w) => addCrossbar(p, 5, 27, 48, w * 0.82) },
  '\u2013': { adv: 44, draw: (p, w) => addCrossbar(p, 4, 40, 48, w * 0.82) },
  '\u2014': { adv: 62, draw: (p, w) => addCrossbar(p, 4, 58, 48, w * 0.82) },
  '+': {
    adv: 52,
    draw: (p, w) => {
      addCrossbar(p, 7, 45, 45 - w * 0.42, w * 0.84);
      p.rect(26 - w * 0.42, 26, w * 0.84, 38);
    },
  },
  '/': { adv: 36, draw: (p, w) => addThickSegment(p, 8, BASE + 4, 28, CAP_T - 2, w * 0.84) },
  '(': {
    adv: 32,
    draw: (p, w) => addEllipticalArcStroke(p, 30, 47, 22, 43, w * 0.9, w * 0.72, Math.PI * 0.62, Math.PI * 1.38),
  },
  ')': {
    adv: 32,
    draw: (p, w) => addEllipticalArcStroke(p, 2, 47, 22, 43, w * 0.9, w * 0.72, -Math.PI * 0.38, Math.PI * 0.38),
  },
  '[': {
    adv: 30,
    draw: (p, w) => {
      p.rect(8, CAP_T - 2, w * 0.85, BASE - CAP_T + 14);
      p.rect(8, CAP_T - 2, 16, w * 0.75);
      p.rect(8, BASE + 12 - w * 0.75, 16, w * 0.75);
    },
  },
  ']': {
    adv: 30,
    draw: (p, w) => {
      p.rect(22 - w * 0.85, CAP_T - 2, w * 0.85, BASE - CAP_T + 14);
      p.rect(6, CAP_T - 2, 16, w * 0.75);
      p.rect(6, BASE + 12 - w * 0.75, 16, w * 0.75);
    },
  },
  '\'': { adv: 20, draw: (p, w) => p.rect(10 - w * 0.42, CAP_T, w * 0.84, 20) },
  '"': {
    adv: 34,
    draw: (p, w) => {
      p.rect(9 - w * 0.4, CAP_T, w * 0.8, 19);
      p.rect(23 - w * 0.4, CAP_T, w * 0.8, 19);
    },
  },
  '\u00b7': { adv: 26, draw: (p, w) => p.circle(13, 47, Math.min(w * 0.65, 6.5)) },
  '\u2248': {
    adv: 52,
    draw: (p, w) => {
      const h = w * 0.72;
      addBezierRibbon(p, 7, 39, 17, 29, 34, 48, 45, 36, h);
      addBezierRibbon(p, 7, 57, 17, 47, 34, 66, 45, 54, h);
    },
  },
  '~': {
    adv: 52,
    draw: (p, w) => {
      addBezierRibbon(p, 7, 48, 17, 38, 34, 57, 45, 45, w * 0.74);
    },
  },
  '%': {
    adv: 74,
    draw: (p, w) => {
      addEllipticalArcStroke(p, 19, 25, 13, 15, w * 0.78, w * 0.72, 0, Math.PI * 2);
      addEllipticalArcStroke(p, 55, 62, 13, 15, w * 0.78, w * 0.72, 0, Math.PI * 2);
      addThickSegment(p, 16, BASE, 58, CAP_T, w * 0.82);
    },
  },
  '$': {
    adv: 54,
    draw: (p, w) => {
      const h = w * 0.82;
      addBezierRibbon(p, 42, 24, 38, 13, 13, 13, 13, 27, h);
      addBezierRibbon(p, 13, 27, 13, 44, 43, 41, 43, 59, h);
      addBezierRibbon(p, 43, 59, 43, 75, 11, 75, 10, 61, h);
      p.rect(27.5 - w * 0.36, CAP_T - 5, w * 0.72, BASE - CAP_T + 11);
    },
  },
  '&': {
    adv: 60,
    draw: (p, w) => {
      addEllipticalArcStroke(p, 26, 25, 13, 13, w * 0.82, w * 0.76, 0, Math.PI * 2);
      addBezierRibbon(p, 22, 37, 6, 46, 7, 74, 28, 74, w * 0.86);
      addBezierRibbon(p, 28, 74, 42, 74, 49, 59, 53, 48, w * 0.82);
      addThickSegment(p, 18, 36, 54, BASE, w * 0.86);
    },
  },
  '>': {
    adv: 48,
    draw: (p, w) => {
      addThickSegment(p, 10, 26, 38, 46, w * 0.84);
      addThickSegment(p, 38, 46, 10, 66, w * 0.84);
    },
  },
  '<': {
    adv: 48,
    draw: (p, w) => {
      addThickSegment(p, 38, 26, 10, 46, w * 0.84);
      addThickSegment(p, 10, 46, 38, 66, w * 0.84);
    },
  },
  '=': {
    adv: 50,
    draw: (p, w) => {
      addCrossbar(p, 7, 43, 38, w * 0.8);
      addCrossbar(p, 7, 43, 54, w * 0.8);
    },
  },

  // Digits
  '0': {
    adv: 55,
    draw: (p, w) => addEllipticalArcStroke(p, 27.5, 43, 21.5, 35, w * 0.98, w * 0.86, 0, Math.PI * 2),
  },
  '1': {
    adv: 50,
    draw: (p, w, _b, s) => {
      addSerifV(p, 27 - w * 0.5, CAP_T, BASE, w, s, 0, 5);
      addThickSegment(p, 12, 23, 27, CAP_T + 4, w * 0.86);
      if (!s) addCrossbar(p, 13, 39, BASE - w * 0.82, w * 0.82);
    },
  },
  '2': {
    adv: 54,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.72 : 0.84);
      addBezierRibbon(p, 10, 27, 11, 10, 44, 10, 44, 28, w * 0.92);
      addBezierRibbon(p, 44, 27, 44, 43, 21, 55, 10, BASE - h * 0.45, w * 0.94);
      addCrossbar(p, 7, 47, BASE - h, h);
    },
  },
  '3': {
    adv: 54,
    draw: (p, w) => {
      const h = w * 0.84;
      addBezierRibbon(p, 11, 21, 15, 10, 44, 10, 43, 25, w * 0.9);
      addBezierRibbon(p, 43, 25, 43, 39, 27, 42, 22, 42, w * 0.86);
      addBezierRibbon(p, 22, 42, 34, 42, 46, 48, 45, 61, w * 0.9);
      addBezierRibbon(p, 45, 61, 45, 76, 13, 77, 10, 64, h);
    },
  },
  '4': {
    adv: 56,
    draw: (p, w) => {
      const h = w * 0.85;
      p.rect(35, CAP_T, w, BASE - CAP_T);
      addThickSegment(p, 37, CAP_T + 2, 6, 56, w * 0.92);
      addCrossbar(p, 5, 50, 54, h);
    },
  },
  '5': {
    adv: 54,
    draw: (p, w) => {
      const h = w * 0.85;
      addCrossbar(p, 10, 45, CAP_T, h);
      p.rect(10, CAP_T, w * 0.92, 30);
      addEllipticalArcStroke(p, 27, 56, 20, 22, w * 0.96, h, -Math.PI * 0.68, Math.PI * 0.92);
    },
  },
  '6': {
    adv: 55,
    draw: (p, w) => {
      const h = w * 0.85;
      addEllipticalArcStroke(p, 28, 56, 20, 22, w * 0.96, h, 0, Math.PI * 2);
      addEllipticalArcStroke(p, 31, 43, 23, 35, w * 0.96, h, Math.PI * 0.95, Math.PI * 1.72);
    },
  },
  '7': {
    adv: 52,
    draw: (p, w) => {
      addCrossbar(p, 6, 46, CAP_T, w * 0.86);
      addThickSegment(p, 43, CAP_T + w * 0.5, 17, BASE, w * 0.95);
    },
  },
  '8': {
    adv: 55,
    draw: (p, w) => {
      const h = w * 0.84;
      addEllipticalArcStroke(p, 27.5, 25, 17.5, 17, w * 0.92, h, 0, Math.PI * 2);
      addEllipticalArcStroke(p, 27.5, 58, 20.5, 20, w * 0.96, h, 0, Math.PI * 2);
    },
  },
  '9': {
    adv: 55,
    draw: (p, w) => {
      const h = w * 0.85;
      addEllipticalArcStroke(p, 27, 30, 20, 22, w * 0.96, h, 0, Math.PI * 2);
      addEllipticalArcStroke(p, 24, 43, 23, 35, w * 0.96, h, -Math.PI * 0.05, Math.PI * 0.72);
    },
  },

  // Uppercase
  A: {
    adv: 64,
    draw: (p, w, _b, s) => {
      addThickSegment(p, 32, CAP_T + 2, 7, BASE, w);
      addThickSegment(p, 32, CAP_T + 2, 57, BASE, w * (s ? 1.05 : 1));
      addCrossbar(p, 16, 48, 53, w * (s ? 0.65 : 0.85));
      if (s) {
        addCrossbar(p, 2, 16, BASE - 3.2, 3.2);
        addCrossbar(p, 48, 62, BASE - 3.2, 3.2);
      }
    },
  },
  B: {
    adv: 60,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.66 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 32, CAP_T, h);
      addCrossbar(p, 9, 31, 40, h);
      addCrossbar(p, 9, 33, BASE - h, h);
      addEllipticalArcStroke(p, 30, 26, 20, 18, w * 0.94, h, -Math.PI * 0.5, Math.PI * 0.5);
      addEllipticalArcStroke(p, 31, 59, 22, 19, w * 0.96, h, -Math.PI * 0.5, Math.PI * 0.5);
    },
  },
  C: {
    adv: 62,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.68 : 0.86);
      addEllipticalArcStroke(p, 35, 43, 27, 35, w, h, Math.PI * 0.22, Math.PI * 1.78);
    },
  },
  D: {
    adv: 64,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.68 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 30, CAP_T, h);
      addCrossbar(p, 9, 30, BASE - h, h);
      addEllipticalArcStroke(p, 29, 43, 28, 35, w, h, -Math.PI * 0.5, Math.PI * 0.5);
    },
  },
  E: {
    adv: 54,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.65 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 47, CAP_T, h);
      addCrossbar(p, 9, 43, 40, h);
      addCrossbar(p, 9, 48, BASE - h, h);
    },
  },
  F: {
    adv: 51,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.65 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 46, CAP_T, h);
      addCrossbar(p, 9, 41, 40, h);
    },
  },
  G: {
    adv: 65,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.68 : 0.86);
      addEllipticalArcStroke(p, 35, 43, 27, 35, w, h, Math.PI * 0.02, Math.PI * 1.78);
      addCrossbar(p, 35, 58, 43, h);
      p.rect(58 - w * 0.94, 43, w * 0.94, 34);
    },
  },
  H: {
    adv: 64,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addSerifV(p, 55 - w, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 55, 40, w * (s ? 0.65 : 0.86));
    },
  },
  I: {
    adv: 28,
    draw: (p, w, _b, s) => addSerifV(p, 14 - w * 0.5, CAP_T, BASE, w, s, s ? 5 : 0, s ? 5 : 0),
  },
  J: {
    adv: 46,
    draw: (p, w, _b, s) => {
      addSerifV(p, 36 - w, CAP_T, 57, w, s, 4, 0);
      addEllipticalArcStroke(p, 21, 56, 15, 22, w * 0.94, w * 0.84, 0, Math.PI * 0.92);
    },
  },
  K: {
    adv: 60,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addThickSegment(p, 16, 48, 52, CAP_T + 1, w * 0.92);
      addThickSegment(p, 26, 38, 54, BASE, w * 0.98);
    },
  },
  L: {
    adv: 51,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 46, BASE - w * (s ? 0.68 : 0.86), w * (s ? 0.68 : 0.86));
    },
  },
  M: {
    adv: 76,
    draw: (p, w, _b, s) => {
      addSerifV(p, 8, CAP_T, BASE, w * 0.94, s);
      addSerifV(p, 68 - w * 0.94, CAP_T, BASE, w * 0.94, s);
      addThickSegment(p, 12, CAP_T + 3, 38, 62, w * 0.88);
      addThickSegment(p, 64, CAP_T + 3, 38, 62, w * 0.88);
    },
  },
  N: {
    adv: 64,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T, BASE, w * 0.94, s);
      addSerifV(p, 55 - w * 0.94, CAP_T, BASE, w * 0.94, s);
      addThickSegment(p, 13, CAP_T + 3, 51, BASE - 3, w * 0.92);
    },
  },
  O: {
    adv: 68,
    draw: (p, w, _b, s) => addEllipticalArcStroke(p, 34, 43, 27, 35, w * 1.02, w * (s ? 0.68 : 0.86), 0, Math.PI * 2),
  },
  P: {
    adv: 57,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.66 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 31, CAP_T, h);
      addCrossbar(p, 9, 31, 47 - h, h);
      addEllipticalArcStroke(p, 29, 27.5, 21, 19.5, w * 0.96, h, -Math.PI * 0.5, Math.PI * 0.5);
    },
  },
  Q: {
    adv: 68,
    draw: (p, w, _b, s) => {
      addEllipticalArcStroke(p, 34, 43, 27, 35, w * 1.02, w * (s ? 0.68 : 0.86), 0, Math.PI * 2);
      addThickSegment(p, 38, 58, 62, BASE + 7, w * 0.88);
    },
  },
  R: {
    adv: 60,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.66 : 0.86);
      addSerifV(p, 9, CAP_T, BASE, w, s);
      addCrossbar(p, 9, 31, CAP_T, h);
      addCrossbar(p, 9, 31, 46 - h, h);
      addEllipticalArcStroke(p, 30, 27, 21, 19, w * 0.96, h, -Math.PI * 0.5, Math.PI * 0.5);
      addThickSegment(p, 33, 44, 54, BASE, w * 0.98);
    },
  },
  S: {
    adv: 56,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.72 : 0.86);
      addBezierRibbon(p, 45, 22, 42, 10, 14, 10, 14, 24, h);
      addBezierRibbon(p, 14, 23, 14, 42, 46, 39, 46, 59, h);
      addBezierRibbon(p, 46, 58, 46, 76, 12, 77, 10, 62, h);
    },
  },
  T: {
    adv: 56,
    draw: (p, w, _b, s) => {
      addSerifV(p, 28 - w * 0.5, CAP_T, BASE, w, s, 0, 5);
      addCrossbar(p, 5, 51, CAP_T, w * (s ? 0.68 : 0.86));
    },
  },
  U: {
    adv: 64,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T, 54, w, s, 3, 0);
      addSerifV(p, 55 - w, CAP_T, 54, w, s, 3, 0);
      addEllipticalArcStroke(p, 32, 52, 23, 26, w, w * (s ? 0.68 : 0.86), 0, Math.PI);
    },
  },
  V: {
    adv: 60,
    draw: (p, w) => {
      addThickSegment(p, 9, CAP_T, 30, BASE - 1, w * 0.95);
      addThickSegment(p, 51, CAP_T, 30, BASE - 1, w * 0.95);
    },
  },
  W: {
    adv: 84,
    draw: (p, w) => {
      addThickSegment(p, 8, CAP_T, 24, BASE - 1, w * 0.9);
      addThickSegment(p, 42, 22, 24, BASE - 1, w * 0.86);
      addThickSegment(p, 42, 22, 60, BASE - 1, w * 0.86);
      addThickSegment(p, 76, CAP_T, 60, BASE - 1, w * 0.9);
    },
  },
  X: {
    adv: 58,
    draw: (p, w) => {
      addThickSegment(p, 9, CAP_T + 1, 49, BASE - 1, w * 0.96);
      addThickSegment(p, 49, CAP_T + 1, 9, BASE - 1, w * 0.96);
    },
  },
  Y: {
    adv: 56,
    draw: (p, w, _b, s) => {
      addThickSegment(p, 8, CAP_T + 1, 28, 45, w * 0.94);
      addThickSegment(p, 48, CAP_T + 1, 28, 45, w * 0.94);
      addSerifV(p, 28 - w * 0.5, 43, BASE, w, s, 0, 5);
    },
  },
  Z: {
    adv: 56,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.68 : 0.86);
      addCrossbar(p, 7, 49, CAP_T, h);
      addThickSegment(p, 47, CAP_T + h * 0.5, 9, BASE - h * 0.5, w * 0.96);
      addCrossbar(p, 7, 50, BASE - h, h);
    },
  },

  // Lowercase
  a: {
    adv: 51,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.66 : 0.74);
      addBezierRibbon(p, 12, 39, 16, 30, 39, 30, 39, 44, h);
      p.rect(42 - w * 0.92, 42, w * 0.92, BASE - 42);
      addEllipticalArcStroke(p, 24, 63, 18, 15, w * 0.88, h, 0, Math.PI * 2);
      if (s) addCrossbar(p, 36, 47, BASE - 3.2, 3.2);
    },
  },
  b: {
    adv: 54,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T - 2, BASE, w * 0.94, s, 3, 0);
      addEllipticalArcStroke(p, 28, 53.5, 20, 24.5, w * 0.92, w * (s ? 0.68 : 0.84), 0, Math.PI * 2);
    },
  },
  c: {
    adv: 48,
    draw: (p, w, _b, s) => {
      addEllipticalArcStroke(p, 26, 53.5, 19.5, 24.5, w * 0.94, w * (s ? 0.68 : 0.84), Math.PI * 0.2, Math.PI * 1.8);
    },
  },
  d: {
    adv: 54,
    draw: (p, w, _b, s) => {
      addSerifV(p, 45 - w * 0.94, CAP_T - 2, BASE, w * 0.94, s, 3, 2);
      addEllipticalArcStroke(p, 26, 53.5, 20, 24.5, w * 0.92, w * (s ? 0.68 : 0.84), 0, Math.PI * 2);
    },
  },
  e: {
    adv: 51,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.64 : 0.74);
      addEllipticalArcStroke(p, 26, 53.5, 20, 25, w * 0.88, h, Math.PI * 0.24, Math.PI * 1.98);
      addCrossbar(p, 8, 44, 47, h * 0.85);
    },
  },
  f: {
    adv: 33,
    draw: (p, w, _b, s) => {
      p.rect(13, 18, w * 0.92, BASE - 18);
      addEllipticalArcStroke(p, 23, 19, 10, 13, w * 0.9, w * 0.8, Math.PI, Math.PI * 1.85);
      addCrossbar(p, 4, 29, X_T + 1, w * 0.8);
      if (s) addCrossbar(p, 8, 25, BASE - 3, 3);
    },
  },
  g: {
    adv: 54,
    draw: (p, w) => {
      const h = w * 0.82;
      addEllipticalArcStroke(p, 26, 52, 19, 23, w * 0.92, h, 0, Math.PI * 2);
      p.rect(45 - w * 0.94, X_T, w * 0.94, 48);
      addEllipticalArcStroke(p, 26, 77, 19, 17, w * 0.92, h, Math.PI * 0.05, Math.PI * 0.95);
    },
  },
  h: {
    adv: 53,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T - 2, BASE, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 27, 47, 18, 18, w * 0.9, w * 0.82, Math.PI, Math.PI * 2);
      addSerifV(p, 45 - w * 0.94, 46, BASE, w * 0.94, s, 0, 3);
    },
  },
  i: {
    adv: 25,
    draw: (p, w, _b, s) => {
      p.circle(12.5, 13, Math.min(w * 0.62, 6.2));
      addSerifV(p, 12.5 - w * 0.47, X_T, BASE, w * 0.94, s, 3, 3);
    },
  },
  j: {
    adv: 26,
    draw: (p, w) => {
      p.circle(15, 13, Math.min(w * 0.62, 6.2));
      p.rect(15 - w * 0.47, X_T, w * 0.94, 51);
      addEllipticalArcStroke(p, 7, 79, 8.5, 15, w * 0.9, w * 0.8, 0, Math.PI * 0.85);
    },
  },
  k: {
    adv: 49,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, CAP_T - 2, BASE, w * 0.94, s, 3, 3);
      addThickSegment(p, 15, 58, 43, X_T, w * 0.88);
      addThickSegment(p, 25, 48, 45, BASE, w * 0.94);
    },
  },
  l: {
    adv: 25,
    draw: (p, w, _b, s) => addSerifV(p, 12.5 - w * 0.47, CAP_T - 2, BASE, w * 0.94, s, 3, 3),
  },
  m: {
    adv: 79,
    draw: (p, w, _b, s) => {
      const sw = w * 0.9;
      addSerifV(p, 8, X_T, BASE, sw, s, 3, 3);
      addEllipticalArcStroke(p, 24, 45, 16, 16, sw, w * 0.8, Math.PI, Math.PI * 2);
      addSerifV(p, 40 - sw * 0.5, 44, BASE, sw, s, 0, 3);
      addEllipticalArcStroke(p, 55, 45, 16, 16, sw, w * 0.8, Math.PI, Math.PI * 2);
      addSerifV(p, 71 - sw, 44, BASE, sw, s, 0, 3);
    },
  },
  n: {
    adv: 53,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, X_T, BASE, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 27, 46, 18, 17, w * 0.9, w * 0.82, Math.PI, Math.PI * 2);
      addSerifV(p, 45 - w * 0.94, 45, BASE, w * 0.94, s, 0, 3);
    },
  },
  o: {
    adv: 54,
    draw: (p, w, _b, s) => addEllipticalArcStroke(p, 27, 53.5, 20.5, 24.5, w * 0.94, w * (s ? 0.68 : 0.84), 0, Math.PI * 2),
  },
  p: {
    adv: 54,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, X_T, DESC, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 28, 53.5, 20, 24.5, w * 0.92, w * (s ? 0.68 : 0.84), 0, Math.PI * 2);
    },
  },
  q: {
    adv: 54,
    draw: (p, w, _b, s) => {
      addSerifV(p, 45 - w * 0.94, X_T, DESC, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 26, 53.5, 20, 24.5, w * 0.92, w * (s ? 0.68 : 0.84), 0, Math.PI * 2);
    },
  },
  r: {
    adv: 36,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, X_T, BASE, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 24, 43, 14, 14, w * 0.88, w * 0.82, Math.PI, Math.PI * 1.78);
    },
  },
  s: {
    adv: 46,
    draw: (p, w, _b, s) => {
      const h = w * (s ? 0.72 : 0.82);
      addBezierRibbon(p, 37, 40, 35, 32, 12, 32, 12, 42, h);
      addBezierRibbon(p, 12, 41, 12, 54, 38, 51, 38, 64, h);
      addBezierRibbon(p, 38, 63, 38, 76, 11, 76, 9, 65, h);
    },
  },
  t: {
    adv: 34,
    draw: (p, w) => {
      p.rect(14, 15, w * 0.92, 48);
      addCrossbar(p, 4, 29, X_T, w * 0.8);
      addEllipticalArcStroke(p, 24, 62, 10, 15, w * 0.9, w * 0.8, Math.PI * 0.12, Math.PI);
    },
  },
  u: {
    adv: 53,
    draw: (p, w, _b, s) => {
      addSerifV(p, 9, X_T, 61, w * 0.94, s, 3, 0);
      addSerifV(p, 45 - w * 0.94, X_T, BASE, w * 0.94, s, 3, 3);
      addEllipticalArcStroke(p, 27, 60, 18, 18, w * 0.9, w * 0.82, 0, Math.PI);
    },
  },
  v: {
    adv: 48,
    draw: (p, w) => {
      addThickSegment(p, 7, X_T, 24, BASE - 1, w * 0.9);
      addThickSegment(p, 41, X_T, 24, BASE - 1, w * 0.9);
    },
  },
  w: {
    adv: 70,
    draw: (p, w) => {
      addThickSegment(p, 7, X_T, 19, BASE - 1, w * 0.86);
      addThickSegment(p, 35, 36, 19, BASE - 1, w * 0.82);
      addThickSegment(p, 35, 36, 51, BASE - 1, w * 0.82);
      addThickSegment(p, 63, X_T, 51, BASE - 1, w * 0.86);
    },
  },
  x: {
    adv: 48,
    draw: (p, w) => {
      addThickSegment(p, 8, X_T, 40, BASE, w * 0.9);
      addThickSegment(p, 40, X_T, 8, BASE, w * 0.9);
    },
  },
  y: {
    adv: 49,
    draw: (p, w) => {
      addThickSegment(p, 7, X_T, 25, 76, w * 0.88);
      addThickSegment(p, 42, X_T, 18, DESC, w * 0.9);
    },
  },
  z: {
    adv: 46,
    draw: (p, w) => {
      const h = w * 0.82;
      addCrossbar(p, 6, 40, X_T, h);
      addThickSegment(p, 38, X_T + h * 0.5, 8, BASE - h * 0.5, w * 0.88);
      addCrossbar(p, 6, 41, BASE - h, h);
    },
  },
};

const KERNING: Record<string, number> = {
  Av: -6, Aw: -5, Ay: -5,
  Ta: -5, Te: -5, To: -5, Tr: -4, Tu: -3, Ty: -4,
  Va: -6, Ve: -5, Vo: -5,
  Wa: -4, We: -4, Wo: -4,
  Ya: -6, Ye: -5, Yo: -5,
  LT: -5, LV: -5, LW: -4, LY: -6,
  '1.': -2, '.1': -2, ', ': -2, ' 1': -2,
};

interface CachedGlyph {
  readonly width: number;
  readonly height: number;
  readonly xOff: number;
  readonly yOff: number;
  readonly alpha: Float32Array;
  readonly advance: number;
}

class FontRenderer {
  private cache = new Map<string, CachedGlyph>();

  private getGlyph(ch: string, size: number, bold: boolean, italic: boolean, serif: boolean, cond: number): CachedGlyph {
    const def = GLYPHS[ch] ?? GLYPHS[' ']!;
    const key = `${ch}|${size.toFixed(2)}|${bold ? 1 : 0}|${italic ? 1 : 0}|${serif ? 1 : 0}|${cond.toFixed(2)}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const scaleY = size / 100;
    const scaleX = scaleY * cond;
    const strokeW = bold ? (serif ? 14.8 : size >= 13.5 ? 15.2 : 13.8) : serif ? 10.6 : 9.6;
    const adv = def.adv * scaleX;
    if (ch === ' ') {
      const g: CachedGlyph = { width: 0, height: 0, xOff: 0, yOff: 0, alpha: new Float32Array(0), advance: adv };
      this.cache.set(key, g);
      return g;
    }

    const pb = new PathBuilder();
    def.draw(pb, strokeW, bold, serif);
    const skew = italic ? -0.18 * scaleX : 0;
    const subpaths = flattenSubpaths(pb.cmds, scaleX, scaleY, 0, 0, skew);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const poly of subpaths) {
      for (const pt of poly) {
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[1] > maxY) maxY = pt[1];
      }
    }

    if (!Number.isFinite(minX)) {
      const g: CachedGlyph = { width: 0, height: 0, xOff: 0, yOff: 0, alpha: new Float32Array(0), advance: adv };
      this.cache.set(key, g);
      return g;
    }

    const xOff = Math.floor(minX) - 1;
    const yOff = Math.floor(minY) - 1;
    const gw = Math.max(1, Math.ceil(maxX) - xOff + 1);
    const gh = Math.max(1, Math.ceil(maxY) - yOff + 1);
    const alpha = new Float32Array(gw * gh);
    const ssaa = 4;
    const xs: number[] = [];
    const rowCov = new Float32Array(gw);

    // Rasterize each closed stroke subpath independently and union via max() so overlapping strokes stay solid
    for (const poly of subpaths) {
      if (poly.length < 3) continue;
      const edges: PolyEdge[] = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        if (Math.abs(a[1] - b[1]) < 1e-6) continue;
        if (a[1] < b[1]) edges.push({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], dir: 1 });
        else edges.push({ x0: b[0], y0: b[1], x1: a[0], y1: a[1], dir: -1 });
      }
      if (edges.length === 0) continue;

      for (let py = 0; py < gh; py++) {
        rowCov.fill(0);
        const worldYBase = yOff + py;
        for (let sy = 0; sy < ssaa; sy++) {
          const scanY = worldYBase + (sy + 0.5) / ssaa;
          xs.length = 0;
          for (let i = 0; i < edges.length; i++) {
            const e = edges[i]!;
            if (scanY >= e.y0 && scanY < e.y1) {
              xs.push(e.x0 + ((scanY - e.y0) / (e.y1 - e.y0)) * (e.x1 - e.x0));
            }
          }
          if (xs.length < 2) continue;
          xs.sort((a, b) => a - b);
          for (let i = 0; i + 1 < xs.length; i += 2) {
            const startX = xs[i]!;
            const endX = xs[i + 1]!;
            const cs = Math.max(0, Math.floor(startX - xOff));
            const ce = Math.min(gw - 1, Math.floor(endX - xOff));
            for (let px = cs; px <= ce; px++) {
              const s = Math.max(startX, xOff + px);
              const e = Math.min(endX, xOff + px + 1);
              if (e > s) rowCov[px] += (e - s) / ssaa;
            }
          }
        }
        const gOff = py * gw;
        for (let px = 0; px < gw; px++) {
          const v = rowCov[px]!;
          if (v > alpha[gOff + px]!) alpha[gOff + px] = v;
        }
      }
    }

    // Crisp gamma boost for legible headline and newsprint dark text down to 300px
    for (let i = 0; i < alpha.length; i++) {
      const v = Math.min(1, alpha[i]!);
      alpha[i] = size <= 18 ? Math.pow(v, 0.78) : v;
    }

    const g: CachedGlyph = { width: gw, height: gh, xOff, yOff, alpha, advance: adv };
    this.cache.set(key, g);
    return g;
  }

  measure(text: string, size: number, bold = false, italic = false, serif = false, cond = 1): number {
    let w = 0;
    const scaleX = (size / 100) * cond;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const def = GLYPHS[ch] ?? GLYPHS[' ']!;
      w += def.adv * scaleX;
      if (i + 1 < text.length) {
        w += (KERNING[ch + text[i + 1]!] ?? 0) * scaleX;
      }
    }
    void bold;
    void italic;
    void serif;
    return w;
  }

  drawText(
    canvas: Canvas2D,
    text: string,
    x: number,
    yTop: number,
    size: number,
    color: RGBA,
    opts?: { bold?: boolean; italic?: boolean; serif?: boolean; cond?: number; align?: 'left' | 'center' | 'right' },
  ): number {
    const bold = opts?.bold ?? false;
    const italic = opts?.italic ?? false;
    const serif = opts?.serif ?? false;
    const cond = opts?.cond ?? 1;
    const align = opts?.align ?? 'left';

    const totalW = this.measure(text, size, bold, italic, serif, cond);
    let penX = align === 'center' ? x - totalW * 0.5 : align === 'right' ? x - totalW : x;
    const baseAlpha = color[3] / 255;
    const scaleX = (size / 100) * cond;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const g = this.getGlyph(ch, size, bold, italic, serif, cond);
      if (g.width > 0) {
        const gx = Math.round(penX) + g.xOff;
        const gy = Math.round(yTop) + g.yOff;
        for (let py = 0; py < g.height; py++) {
          const dy = gy + py;
          if (dy < 0 || dy >= canvas.height) continue;
          const rowOff = dy * canvas.width;
          const gRow = py * g.width;
          for (let px = 0; px < g.width; px++) {
            const dx = gx + px;
            if (dx < 0 || dx >= canvas.width) continue;
            const a = g.alpha[gRow + px]! * baseAlpha;
            if (a > 0.004) canvas.blendPixel((rowOff + dx) * 4, color[0], color[1], color[2], a);
          }
        }
      }
      penX += g.advance;
      if (i + 1 < text.length) {
        penX += (KERNING[ch + text[i + 1]!] ?? 0) * scaleX;
      }
    }
    return totalW;
  }

  wrapText(text: string, maxWidth: number, size: number, bold = false, italic = false, serif = false, cond = 1): string[] {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let cur = '';
    for (const word of words) {
      const cand = cur ? `${cur} ${word}` : word;
      if (this.measure(cand, size, bold, italic, serif, cond) <= maxWidth || !cur) {
        cur = cand;
      } else {
        lines.push(cur);
        cur = word;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }
}

// ---------- PNG Encoder (RGB 24-bit with per-scanline optimal filter) ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc, false);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodePNG(canvas: Canvas2D): Buffer {
  const w = canvas.width;
  const h = canvas.height;
  const stride = w * 3;
  const raw = new Uint8Array(h * (1 + stride));
  const curRow = new Uint8Array(stride);
  const prevRow = new Uint8Array(stride);
  const cand0 = new Uint8Array(stride);
  const cand1 = new Uint8Array(stride);
  const cand2 = new Uint8Array(stride);
  const cand4 = new Uint8Array(stride);

  for (let y = 0; y < h; y++) {
    const srcOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      const si = srcOff + x * 4;
      const di = x * 3;
      curRow[di] = canvas.buf[si]!;
      curRow[di + 1] = canvas.buf[si + 1]!;
      curRow[di + 2] = canvas.buf[si + 2]!;
    }

    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s4 = 0;
    for (let i = 0; i < stride; i++) {
      const x = curRow[i]!;
      const a = i >= 3 ? curRow[i - 3]! : 0;
      const b = prevRow[i]!;
      const c = i >= 3 ? prevRow[i - 3]! : 0;

      cand0[i] = x;
      const d1 = (x - a) & 0xff;
      cand1[i] = d1;
      const d2 = (x - b) & 0xff;
      cand2[i] = d2;
      const d4 = (x - paeth(a, b, c)) & 0xff;
      cand4[i] = d4;

      s0 += x < 128 ? x : 256 - x;
      s1 += d1 < 128 ? d1 : 256 - d1;
      s2 += d2 < 128 ? d2 : 256 - d2;
      s4 += d4 < 128 ? d4 : 256 - d4;
    }

    let bestFilter = 0;
    let bestBuf = cand0;
    let bestScore = s0;
    if (s1 < bestScore) { bestScore = s1; bestFilter = 1; bestBuf = cand1; }
    if (s2 < bestScore) { bestScore = s2; bestFilter = 2; bestBuf = cand2; }
    if (s4 < bestScore) { bestScore = s4; bestFilter = 4; bestBuf = cand4; }

    const outOff = y * (1 + stride);
    raw[outOff] = bestFilter;
    raw.set(bestBuf, outOff + 1);
    prevRow.set(curRow);
  }

  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, w, false);
  idv.setUint32(4, h, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 9 });
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIHDR = pngChunk('IHDR', ihdr);
  const cIDAT = pngChunk('IDAT', compressed);
  const cIEND = pngChunk('IEND', new Uint8Array(0));
  return Buffer.concat([sig, cIHDR, cIDAT, cIEND]);
}

// ---------- Editorial Broadsheet Content, World Map, Charts & 16 Custom Scenes ----------

const PAPER = hex('#F6F1E5');
const CARD_BG = hex('#FCF9F1');
const BAND_BG = hex('#EBE4D3');
const INK = hex('#0B0D14');
const INK_2 = hex('#383E4B');
const SLATE = hex('#5D6473');
const RULE = hex('#CEC5B0');
const NAVY = hex('#132238');
const GOLD = hex('#E7BA52');
const CRIMSON = hex('#B5252B');
const BLUE = hex('#175B96');
const GREEN = hex('#1C6E49');
const ORANGE = hex('#C4551A');
const AMBER = hex('#BA7510');
const INDIGO = hex('#483B8E');
const TEAL = hex('#136A73');
const WHITE = hex('#FFFFFF');

type VerifyStatus = 'OFFICIAL' | 'CONFIRMED' | 'REPORTED' | 'CLAIM';

interface CardStory {
  readonly id: number;
  readonly status: VerifyStatus;
  readonly topic: string;
  readonly region: string;
  readonly regionColor: RGBA;
  readonly headline: string;
  readonly metric: string;
  readonly summary: string;
  readonly source: string;
  readonly drawScene: (c: Canvas2D, x: number, y: number, w: number, h: number, f: FontRenderer) => void;
}

interface WireStory {
  readonly id: number;
  readonly place: string;
  readonly text: string;
  readonly source: string;
  readonly color: RGBA;
}

function statusColor(status: VerifyStatus): RGBA {
  if (status === 'OFFICIAL') return GREEN;
  if (status === 'CONFIRMED') return BLUE;
  if (status === 'REPORTED') return ORANGE;
  return AMBER;
}

function drawBadge(c: Canvas2D, f: FontRenderer, x: number, y: number, label: string, bg: RGBA, fg: RGBA, size = 7.5): number {
  const tw = f.measure(label, size, true, false, false, 0.94);
  const w = Math.ceil(tw + 9);
  c.fillRoundRect(x, y, w, 12.5, 2.5, solid(bg));
  f.drawText(c, label, x + 4.5, y + 2.3, size, fg, { bold: true, cond: 0.94 });
  return w;
}

function drawPinCircle(c: Canvas2D, f: FontRenderer, cx: number, cy: number, r: number, num: number, fill: RGBA, ring = WHITE): void {
  c.fillCircle(cx, cy, r + 1.1, solid(ring));
  c.fillCircle(cx, cy, r, solid(fill));
  const txt = String(num);
  f.drawText(c, txt, cx, cy - r * 0.62, r * 1.18, WHITE, { bold: true, align: 'center', cond: 0.92 });
}

// ---------- Geographic World Map (Equirectangular Projection) ----------

const CONTINENT_POLYS: readonly (readonly [number, number][])[] = [
  // North America + Greenland
  [[-166,65],[-162,70],[-138,69],[-118,73],[-95,74],[-78,72],[-64,63],[-56,52],[-66,44],[-76,35],[-81,25],[-84,30],[-97,26],[-96,19],[-88,21],[-84,11],[-78,8],[-83,9],[-92,14],[-105,20],[-112,28],[-117,32],[-124,42],[-125,49],[-138,59],[-154,59],[-166,65]],
  [[-55,82],[-22,82],[-18,74],[-38,65],[-45,60],[-52,66],[-58,76],[-55,82]],
  // South America
  [[-78,9],[-70,12],[-60,8],[-50,1],[-35,-6],[-38,-14],[-41,-22],[-52,-33],[-63,-41],[-68,-54],[-74,-53],[-73,-42],[-71,-30],[-71,-18],[-81,-5],[-78,9]],
  // Falklands
  [[-61,-51],[-57,-51],[-58,-53],[-61,-53]],
  // Europe + UK + Scandinavia + Mediterranean
  [[-9,37],[-9,43],[-2,44],[-4,48],[2,51],[8,54],[7,58],[5,62],[18,70],[30,70],[38,66],[44,68],[56,68],[60,55],[46,45],[36,45],[29,41],[26,38],[22,37],[18,40],[15,38],[12,44],[6,43],[3,42],[-5,36],[-9,37]],
  [[-6,50],[-5,58],[-2,58],[1,52],[-6,50]],
  [[-10,52],[-9,55],[-6,54],[-7,51],[-10,52]],
  // Africa + Madagascar
  [[-17,15],[-13,28],[-6,36],[10,37],[12,33],[25,31],[33,31],[40,20],[43,12],[51,12],[45,2],[40,-6],[40,-16],[34,-26],[28,-33],[18,-34],[14,-22],[12,-12],[9,4],[2,6],[-8,4],[-15,10],[-17,15]],
  [[44,-25],[49,-12],[50,-16],[47,-25],[44,-25]],
  // Asia + Middle East + India + SE Asia + Kamchatka
  [[28,41],[36,37],[35,31],[43,14],[58,22],[56,26],[62,25],[68,23],[73,15],[77,8],[82,15],[88,22],[92,20],[97,16],[100,13],[103,2],[105,9],[109,13],[108,21],[116,23],[121,31],[120,38],[126,38],[130,42],[140,51],[138,57],[152,61],[162,60],[164,53],[156,51],[160,64],[178,66],[168,70],[135,71],[104,76],[74,73],[60,69],[58,54],[46,45],[36,45],[28,41]],
  // Taiwan, Japan, Philippines, Borneo, Sumatra/Java
  [[120,25],[122,25],[121,22],[120,23]],
  [[130,31],[136,34],[141,38],[145,44],[141,45],[138,37],[131,34],[130,31]],
  [[120,18],[124,14],[126,8],[122,7],[120,13]],
  [[109,2],[117,5],[118,-2],[112,-3],[109,2]],
  [[96,5],[105,-5],[114,-8],[105,-7],[98,1],[96,5]],
  // Australia + NZ
  [[114,-22],[122,-17],[131,-12],[136,-12],[138,-15],[142,-11],[146,-18],[153,-26],[150,-37],[144,-38],[138,-35],[129,-32],[115,-34],[114,-22]],
  [[145,-41],[148,-41],[147,-43],[145,-41]],
  [[172,-35],[178,-38],[174,-42],[167,-46],[171,-43],[175,-39],[172,-35]],
];

interface MapPin {
  readonly id: number;
  readonly lon: number;
  readonly lat: number;
  readonly label: string;
}

interface MapCallout {
  readonly id: number;
  readonly lon: number;
  readonly lat: number;
  readonly tag?: string;
  readonly dx?: number;
  readonly dy?: number;
}

const MAP_PINS: readonly MapPin[] = [
  { id: 1, lon: 121.5, lat: 25.0, label: '1 Taipei' },
  { id: 2, lon: 145.0, lat: -37.8, label: '2 Melbourne' },
  { id: 3, lon: 71.1, lat: 34.9, label: '3 Kunar' },
  { id: 4, lon: 39.0, lat: 57.5, label: '4 Moscow/Kyiv' },
  { id: 5, lon: -2.0, lat: 53.5, label: '5 London/AI' },
  { id: 6, lon: 23.5, lat: 35.5, label: '6 Crete' },
  { id: 7, lon: 97.1, lat: 19.7, label: '7 Moe Bye' },
  { id: 8, lon: 39.2, lat: 32.0, label: '8 Jerusalem' },
  { id: 9, lon: -118.4, lat: 33.9, label: '9 LA' },
  { id: 10, lon: -74.0, lat: 40.7, label: '10 NYC' },
  { id: 11, lon: -59.0, lat: -51.7, label: '11 Falklands' },
  { id: 12, lon: -56.2, lat: -34.9, label: '12 Montevideo' },
  { id: 13, lon: 27.1, lat: -32.8, label: '13 E. Cape' },
  { id: 14, lon: 105.0, lat: 42.0, label: '14 Orbit' },
  { id: 15, lon: -96.5, lat: 39.5, label: '15 US Retail' },
  { id: 16, lon: 31.8, lat: 29.8, label: '16 Gaza' },
];

const MAP_CALLOUTS: readonly MapCallout[] = [
  { id: 1, lon: 121.5, lat: 25.0, tag: 'TAIWAN VOTE', dx: 8, dy: -5 },
  { id: 2, lon: 145.0, lat: -37.8, tag: 'VICTORIA', dx: -44, dy: 9 },
  { id: 3, lon: 71.1, lat: 34.9, tag: 'KUNAR', dx: 8, dy: -4 },
  { id: 4, lon: 39.0, lat: 57.5, tag: '1,246 DRONES', dx: 8, dy: -8 },
  { id: 5, lon: -2.0, lat: 53.5, tag: 'AI CRYPTO', dx: -52, dy: -9 },
  { id: 9, lon: -118.4, lat: 33.9, tag: 'M5.0 LA', dx: -42, dy: 8 },
  { id: 10, lon: -74.0, lat: 40.7, tag: 'MACY\'S 100th', dx: 8, dy: -6 },
  { id: 11, lon: -59.0, lat: -51.7, tag: 'ITLOS 18-3', dx: 8, dy: -2 },
  { id: 14, lon: 105.0, lat: 42.0, tag: 'TIANGONG', dx: -26, dy: -16 },
  { id: 15, lon: -96.5, lat: 39.5, tag: '$13.1B FRI', dx: -24, dy: -16 },
  { id: 16, lon: 31.8, lat: 29.8, tag: 'GAZA MSF', dx: -16, dy: 11 },
];

function drawDarkAtlasMap(c: Canvas2D, f: FontRenderer, x: number, y: number, w: number, h: number): void {
  c.fillRect(x, y, w, h, solid(CARD_BG));
  c.strokeRoundRect(x, y, w, h, 0, 1, RULE);

  c.fillRect(x, y, w, 17, solid(NAVY));
  f.drawText(c, 'GLOBAL ATLAS — WHERE 28 NOVEMBER HAPPENED', x + 7, y + 3.5, 9.2, GOLD, { bold: true });
  f.drawText(c, '16 illustrated scenes + orbit', x + w - 7, y + 4, 8.0, hex('#D6DFEC'), { align: 'right', cond: 0.94 });

  const mx = x + 3;
  const my = y + 18;
  const mw = w - 6;
  const mh = h - 41;

  c.pushClip(mx, my, mw, mh);
  c.fillRect(mx, my, mw, mh, linGrad(mx, my, mx, my + mh, [[0, hex('#12263F')], [0.55, hex('#193657')], [1, hex('#11233A')]]));

  const projX = (lon: number): number => mx + ((lon + 180) / 360) * mw;
  const projY = (lat: number): number => my + ((84 - lat) / 146) * mh;

  for (let lon = -120; lon <= 120; lon += 60) {
    const gx = projX(lon);
    c.line(gx, my, gx, my + mh, 0.6, hex('#2B5278', 150));
  }
  for (let lat = -30; lat <= 60; lat += 30) {
    const gy = projY(lat);
    c.line(mx, gy, mx + mw, gy, 0.6, lat === 0 ? hex('#3E739F', 180) : hex('#2B5278', 150));
  }

  for (const poly of CONTINENT_POLYS) {
    const pts = poly.map(([lon, lat]) => [projX(lon), projY(lat)] as [number, number]);
    const p = new PathBuilder().polygon(pts);
    c.fillPath(p, solid(hex('#E6DEC6')), 3);
    c.strokePolyline(pts, 0.8, hex('#6B634E'));
  }

  // Glowing Tiangong orbital trajectory curve
  const orb = new PathBuilder();
  for (let i = 0; i <= 34; i++) {
    const t = i / 34;
    const lon = -168 + t * 336;
    const lat = 41 * Math.sin(t * Math.PI * 1.45 - 0.3);
    const ox = projX(lon);
    const oy = projY(lat);
    if (i === 0) orb.moveTo(ox, oy);
    else orb.lineTo(ox, oy);
  }
  c.strokePath(orb, 1.3, hex('#58D5F7', 200), [5, 3]);

  // Subtle gold dots for major wire locations (Kamchatka, Algeria, Nigeria, Peru, Qatar, Vietnam, Aden, Donghae)
  const wireDots: readonly [number, number][] = [
    [158.6, 53.6], [3.0, 36.7], [7.5, 9.1], [-80.6, -5.2], [51.5, 25.4],
    [19.8, 41.3], [108.8, 15.1], [129.1, 37.5], [47.3, 13.4], [-17.0, 14.4],
  ];
  for (const [lon, lat] of wireDots) {
    c.fillCircle(projX(lon), projY(lat), 2.3, solid(GOLD));
  }

  // Callout hotspot labels
  for (const co of MAP_CALLOUTS) {
    if (!co.tag) continue;
    const px = projX(co.lon) + (co.dx ?? 0);
    const py = projY(co.lat) + (co.dy ?? 0);
    const tw = Math.ceil(f.measure(co.tag, 6.9, true, false, false, 0.94) + 7);
    const bx = Math.max(mx + 2, Math.min(mx + mw - tw - 2, px));
    const by = Math.max(my + 2, Math.min(my + mh - 12, py));
    c.fillRoundRect(bx, by, tw, 10.5, 2, solid(hex('#0A1524', 215)));
    c.strokeRoundRect(bx, by, tw, 10.5, 2, 0.6, co.id === 1 ? GOLD : hex('#5FA8D3', 180));
    f.drawText(c, co.tag, bx + 3.5, by + 1.8, 6.9, co.id === 1 ? GOLD : WHITE, { bold: true, cond: 0.94 });
  }

  for (const pin of MAP_PINS) {
    const px = projX(pin.lon);
    const py = projY(pin.lat);
    const fill = pin.id === 1 ? CRIMSON : pin.id === 14 ? TEAL : pin.id === 15 ? GREEN : pin.id === 16 ? CRIMSON : NAVY;
    const ring = pin.id === 1 || pin.id === 15 ? GOLD : WHITE;
    drawPinCircle(c, f, px, py, 5.8, pin.id, fill, ring);
  }
  c.popClip();

  // Concise 2-row numbered key strip below map (16 pins)
  const keyY = my + mh + 3;
  const row1 = MAP_PINS.slice(0, 8);
  const row2 = MAP_PINS.slice(8);
  const drawKeyRow = (pins: readonly MapPin[], ry: number): void => {
    const step = (w - 10) / 8;
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i]!;
      const numStr = String(pin.id);
      const nameStr = pin.label.slice(numStr.length + 1);
      const kx = x + 5 + i * step;
      const numCol = pin.id === 1 || pin.id === 16 ? CRIMSON : pin.id === 15 ? GREEN : NAVY;
      const nw = f.drawText(c, numStr, kx, ry, 7.1, numCol, { bold: true, cond: 0.92 });
      f.drawText(c, ` ${nameStr}`, kx + nw, ry, 7.1, INK_2, { cond: 0.91 });
    }
  };
  drawKeyRow(row1, keyY);
  drawKeyRow(row2, keyY + 9.2);
}

// ---------- 16 Bespoke Editorial Illustrations (Proportional to Bounding Box) ----------

function drawSceneTaipei(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#112340')], [0.55, hex('#2B5282')], [1, hex('#E09B60')]]));
  // Mountain silhouette
  c.fillPath(
    new PathBuilder().polygon([[x, y + h], [x, y + h * 0.72], [x + w * 0.25, y + h * 0.6], [x + w * 0.54, y + h * 0.68], [x + w * 0.82, y + h * 0.56], [x + w, y + h * 0.66], [x + w, y + h]]),
    solid(hex('#1B3050')),
  );
  // Radar & 3 jets (33 aircraft / 8 warships)
  c.strokePath(new PathBuilder().arc(x + 32, y + 26, 22, 20, -0.4, 1.3), 1, hex('#7FD8F0', 140), [3, 3]);
  c.strokePath(new PathBuilder().arc(x + 32, y + 26, 34, 30, -0.45, 1.2), 0.9, hex('#7FD8F0', 95), [3, 3]);
  for (const [jx, jy] of [[x + 30, y + 18], [x + 54, y + 12], [x + 68, y + 25]] as const) {
    c.fillPath(new PathBuilder().polygon([[jx, jy], [jx + 11, jy + 3], [jx + 4, jy + 5], [jx + 2, jy + 8], [jx + 1, jy + 4.5]]), solid(hex('#D5E3F5')));
  }
  // Ballot box + ballot
  const bx = x + w * 0.28;
  const by = y + h - 38;
  c.fillRoundRect(bx, by, 48, 34, 3, solid(hex('#F7F2E6')));
  c.strokeRoundRect(bx, by, 48, 34, 3, 1.2, NAVY);
  c.fillRect(bx + 10, by + 5, 28, 3, solid(NAVY));
  c.fillPath(new PathBuilder().polygon([[bx + 15, by - 11], [bx + 34, by - 8], [bx + 31, by + 6], [bx + 13, by + 6]]), solid(WHITE));
  c.fillCircle(bx + 24, by - 1, 2.8, solid(CRIMSON));
  c.fillRoundRect(bx + 8, by + 13, 32, 13, 2, solid(BLUE));
  // Patrol ship
  c.fillPath(new PathBuilder().polygon([[x + w * 0.48, y + h - 10], [x + w * 0.59, y + h - 10], [x + w * 0.57, y + h - 4], [x + w * 0.5, y + h - 4]]), solid(hex('#9AB0CA')));
  c.fillRect(x + w * 0.52, y + h - 15, 9, 5, solid(hex('#C5D5E8')));
  // Taipei 101 scaled cleanly inside h
  const tx = x + w * 0.74;
  const baseY = y + h;
  c.fillRect(tx - 12, baseY - 14, 24, 14, solid(hex('#264A6E')));
  for (let tier = 0; tier < 5; tier++) {
    const ty = baseY - 22 - tier * 8.5;
    const tw = 20 - tier * 1.1;
    c.fillPath(new PathBuilder().polygon([[tx - tw * 0.56, ty], [tx + tw * 0.56, ty], [tx + tw * 0.43, ty + 8.5], [tx - tw * 0.43, ty + 8.5]]), solid(tier % 2 === 0 ? hex('#33678E') : hex('#2A587A')));
    c.fillRect(tx - tw * 0.28, ty + 2.5, tw * 0.56, 1.5, solid(hex('#F8D978', 190)));
  }
  c.fillRect(tx - 1.5, baseY - 69, 3, 12, solid(hex('#8DC2DF')));
  c.fillCircle(tx, baseY - 70, 2, solid(hex('#FFE58A')));
  // Nuclear cooling tower icon (Prop 22)
  const nx = x + w - 26;
  const ny = y + h - 22;
  c.fillPath(new PathBuilder().polygon([[nx - 8, ny + 22], [nx - 5, ny + 4], [nx + 5, ny + 4], [nx + 8, ny + 22]]), solid(hex('#CBD5E1')));
  c.fillCircle(nx - 1, ny, 3.5, solid(hex('#F3F5F8', 200)));
  c.fillCircle(nx + 4, ny - 4, 4.5, solid(hex('#F3F5F8', 170)));
  c.popClip();
}

function drawSceneVictoria(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#10436B')], [0.62, hex('#29769A')], [1, hex('#D6AF6A')]]));
  // Southern Cross stars in upper sky
  for (const [sx, sy] of [[w * 0.22, h * 0.24], [w * 0.36, h * 0.16], [w * 0.48, h * 0.26], [w * 0.35, h * 0.37]] as const) {
    c.fillCircle(x + sx, y + sy, 2, solid(WHITE));
  }
  // Melbourne Parliament colonnade across w
  const py = y + h - 42;
  c.fillRect(x + 12, py, w - 24, 34, solid(hex('#EFE3CA')));
  c.fillRect(x + 8, py - 5, w - 16, 6, solid(hex('#D3BF99')));
  c.fillPath(new PathBuilder().polygon([[x + 24, py - 5], [x + w * 0.5, py - 24], [x + w - 24, py - 5]]), solid(hex('#E3D2B2')));
  for (let i = 0; i < 5; i++) {
    c.fillRect(x + 18 + i * ((w - 42) / 4), py + 3, 6, 26, solid(hex('#C0AA83')));
  }
  // Red Labor baseline bar overtaken by bold rising blue Coalition swing arrow
  c.fillRect(x + 10, y + h - 14, w * 0.48, 8, solid(hex('#C93A3A')));
  c.fillPath(
    new PathBuilder().polygon([[x + 22, y + h - 18], [x + w - 26, y + 26], [x + w - 36, y + 23], [x + w - 12, y + 18], [x + w - 16, y + 40], [x + w - 21, y + 32], [x + 29, y + h - 11]]),
    solid(hex('#75C7FF')),
  );
  c.popClip();
}

function drawSceneAfghanistan(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#3A2B2E')], [0.55, hex('#8E513B')], [1, hex('#D99B66')]]));
  c.fillPath(new PathBuilder().polygon([[x, y + h], [x, y + h * 0.58], [x + w * 0.28, y + h * 0.34], [x + w * 0.55, y + h * 0.62], [x + w * 0.82, y + h * 0.3], [x + w, y + h * 0.55], [x + w, y + h]]), solid(hex('#5C3B31')));
  c.fillRect(x + w * 0.12, y + h * 0.54, w * 0.42, h * 0.46, solid(hex('#C7A683')));
  c.fillRect(x + w * 0.17, y + h * 0.68, w * 0.08, h * 0.32, solid(hex('#3D2721')));
  c.fillRect(x + w * 0.3, y + h * 0.68, w * 0.08, h * 0.32, solid(hex('#3D2721')));
  for (const [cx, cy, r, col] of [
    [x + w * 0.68, y + h * 0.72, h * 0.26, hex('#E06D28', 210)],
    [x + w * 0.71, y + h * 0.48, h * 0.3, hex('#4B4646', 220)],
    [x + w * 0.77, y + h * 0.26, h * 0.22, hex('#363232', 200)],
  ] as const) {
    c.fillCircle(cx, cy, r, solid(col));
  }
  c.popClip();
}

function drawSceneDrones(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x + w, y, [[0, hex('#121E33')], [0.5, hex('#1C2D49')], [1, hex('#101929')]]));
  c.fillRect(x + 12, y + h * 0.52, 16, h * 0.48, solid(hex('#2B3E5E')));
  c.fillPath(new PathBuilder().polygon([[x + 15, y + h * 0.52], [x + 20, y + h * 0.24], [x + 25, y + h * 0.52]]), solid(hex('#3E557B')));
  c.fillCircle(x + 20, y + h * 0.22, 1.8, solid(CRIMSON));
  c.fillRect(x + w - 38, y + h * 0.56, 26, h * 0.44, solid(hex('#2B3E5E')));
  c.fillCircle(x + w - 25, y + h * 0.52, 8, solid(GOLD));
  c.strokePolyline([[x + w - 52, y + h * 0.4], [x + w - 46, y + h * 0.6], [x + w - 50, y + h * 0.62], [x + w - 44, y + h * 0.84]], 1.6, hex('#FFE27A'));
  c.strokePath(new PathBuilder().arc(x + w * 0.5, y + h, w * 0.22, h * 0.75, Math.PI * 1.1, Math.PI * 1.9), 1, hex('#6EE2FF', 130), [4, 3]);
  for (const [fx, fy, burst] of [[0.32, 0.45, true], [0.46, 0.32, false], [0.59, 0.5, true], [0.71, 0.34, false]] as const) {
    const dx = x + w * fx;
    const dy = y + h * fy;
    c.line(dx - 7, dy, dx + 7, dy, 1.5, hex('#D5E0F0'));
    c.line(dx, dy - 3.5, dx, dy + 3.5, 1.5, hex('#D5E0F0'));
    if (burst) c.fillCircle(dx, dy, 5.5, radGrad(dx, dy, 5.5, [[0, hex('#FFF2A6')], [0.6, hex('#F26C29', 180)], [1, hex('#F26C29', 0)]]));
  }
  c.popClip();
}

function drawSceneCrypto(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x + w, y + h, [[0, hex('#0E1D2D')], [1, hex('#163B4D')]]));
  for (let gx = x + 16; gx < x + w; gx += 22) c.line(gx, y, gx, y + h, 0.6, hex('#2E6F88', 75));
  for (let gy = y + 12; gy < y + h; gy += 14) c.line(x, gy, x + w, gy, 0.6, hex('#2E6F88', 75));
  const nodes: readonly [number, number][] = [[w * 0.68, h * 0.3], [w * 0.84, h * 0.26], [w * 0.76, h * 0.56], [w * 0.91, h * 0.54], [w * 0.7, h * 0.82], [w * 0.86, h * 0.82]];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      c.line(x + nodes[i]![0], y + nodes[i]![1], x + nodes[j]![0], y + nodes[j]![1], 0.9, hex('#5EEAD4', 110));
    }
  }
  for (const [nx, ny] of nodes) c.fillCircle(x + nx, y + ny, 2.8, solid(hex('#5EEAD4')));
  const lx = x + w * 0.36;
  const ly = y + h * 0.44;
  c.strokePath(new PathBuilder().arc(lx + 12, ly, 9, 10, Math.PI, Math.PI * 2), 2.8, GOLD);
  c.fillRoundRect(lx, ly, 24, 20, 3, solid(GOLD));
  c.strokePolyline([[lx + 16, ly + 1], [lx + 9, ly + 8], [lx + 15, ly + 13], [lx + 9, ly + 19]], 1.6, NAVY);
  c.popClip();
}

function drawSceneCrete(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#163C66')], [0.55, hex('#1D6B8E')], [1, hex('#0E3B59')]]));
  c.fillPath(new PathBuilder().polygon([[x, y + h], [x, y + h * 0.32], [x + w * 0.18, y + h * 0.42], [x + w * 0.26, y + h * 0.68], [x, y + h * 0.78]]), solid(hex('#756653')));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.72, y + h * 0.38], [x + w * 0.3, y + h * 0.52], [x + w * 0.33, y + h * 0.8]]), solid(hex('#FFE99B', 85)));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.27, y + h * 0.62], [x + w * 0.47, y + h * 0.62], [x + w * 0.44, y + h * 0.78], [x + w * 0.3, y + h * 0.78]]), solid(hex('#5C3E2A')));
  for (let i = 0; i < 6; i++) c.fillCircle(x + w * (0.3 + i * 0.028), y + h * 0.55, 2.2, solid(hex('#F09B4A')));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.61, y + h * 0.58], [x + w * 0.88, y + h * 0.54], [x + w * 0.86, y + h * 0.78], [x + w * 0.64, y + h * 0.78]]), solid(hex('#E85A26')));
  c.fillRect(x + w * 0.69, y + h * 0.39, w * 0.11, h * 0.19, solid(WHITE));
  c.line(x, y + h * 0.83, x + w, y + h * 0.83, 1.4, hex('#9ED7EE', 140), [10, 5]);
  c.popClip();
}

function drawSceneMyanmar(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#241A2C')], [0.6, hex('#6B3438')], [1, hex('#C96C3E')]]));
  c.fillPath(new PathBuilder().polygon([[x, y + h], [x, y + h * 0.66], [x + w * 0.38, y + h * 0.48], [x + w, y + h * 0.7], [x + w, y + h]]), solid(hex('#2B2028')));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.15, y + h], [x + w * 0.23, y + h * 0.6], [x + w * 0.45, y + h * 0.6], [x + w * 0.52, y + h]]), solid(hex('#D9B98A')));
  for (const [fx, fy] of [[0.2, 0.52], [0.28, 0.46], [0.36, 0.5], [0.44, 0.52]] as const) c.fillCircle(x + w * fx, y + h * fy, 2.8, solid(hex('#FFD268')));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.76, y + h * 0.24], [x + w * 0.87, y + h * 0.35], [x + w * 0.8, y + h * 0.4]]), solid(hex('#141720')));
  c.fillCircle(x + w * 0.61, y + h * 0.65, h * 0.22, solid(hex('#3A363B', 220)));
  c.fillCircle(x + w * 0.63, y + h * 0.42, h * 0.26, solid(hex('#29262B', 190)));
  c.fillCircle(x + w * 0.61, y + h * 0.8, h * 0.14, solid(hex('#EB6E2D', 200)));
  c.popClip();
}

function drawSceneJerusalem(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#1F3F6B')], [0.65, hex('#4F78A8')], [1, hex('#E8D3A8')]]));
  c.fillRect(x + 22, y + h * 0.46, w - 44, h * 0.54, solid(hex('#E6D6B8')));
  for (let cx = x + 34; cx <= x + w - 40; cx += 24) c.fillRect(cx, y + h * 0.48, 6, h * 0.52, solid(hex('#CBB794')));
  c.fillRect(x + w * 0.22, y + h * 0.62, 20, h * 0.38, solid(hex('#1B487E')));
  c.fillRect(x + w * 0.7, y + h * 0.62, 20, h * 0.38, solid(hex('#1B487E')));
  c.strokePath(new PathBuilder().arc(x + w * 0.5, y + h * 0.62, 16, 11, Math.PI * 0.15, Math.PI * 0.85), 2, GOLD);
  c.strokePath(new PathBuilder().arc(x + w * 0.5, y + h * 0.62, 16, 11, Math.PI * 1.15, Math.PI * 1.85), 2, WHITE);
  c.popClip();
}

function drawSceneLAQuake(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#3A254B')], [0.6, hex('#9E464E')], [1, hex('#E88F5A')]]));
  c.fillRect(x, y + h * 0.8, w, h * 0.2, solid(hex('#202A42')));
  c.strokePath(new PathBuilder().arc(x + w * 0.74, y + h * 0.82, 20, 18, Math.PI, Math.PI * 2), 2.2, hex('#E6ECF5'));
  c.fillRect(x + w * 0.74 - 12, y + h * 0.58, 24, 4, solid(hex('#E6ECF5')));
  c.line(x + 32, y + h * 0.82, x + 36, y + h * 0.38, 2, hex('#1D172B'));
  for (const ang of [-2.4, -1.7, -0.8, -0.2] as const) {
    c.line(x + 36, y + h * 0.38, x + 36 + Math.cos(ang) * 13, y + h * 0.38 + Math.sin(ang) * 9, 1.4, hex('#1D172B'));
  }
  for (const r of [9, 18, 27] as const) c.strokePath(new PathBuilder().circle(x + w * 0.43, y + h * 0.68, r), 1.3, hex('#FFDF8A', 210 - r * 4));
  c.strokePolyline([[x + w * 0.25, y + h * 0.52], [x + w * 0.34, y + h * 0.52], [x + w * 0.38, y + h * 0.24], [x + w * 0.41, y + h * 0.76], [x + w * 0.44, y + h * 0.2], [x + w * 0.48, y + h * 0.68], [x + w * 0.51, y + h * 0.52], [x + w * 0.6, y + h * 0.52]], 1.7, WHITE);
  c.popClip();
}

function drawSceneMacys(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#215282')], [0.7, hex('#5C99C7')], [1, hex('#BBD8EC')]]));
  for (const [fx, fw, fh] of [[0.05, 16, 32], [0.16, 20, 42], [0.72, 18, 38], [0.84, 20, 30]] as const) {
    c.fillRect(x + w * fx, y + h - fh, fw, fh, solid(hex('#263B57')));
  }
  c.fillCircle(x + w * 0.16, y + 15, 9, solid(hex('#728CA8')));
  c.fillCircle(x + w * 0.22, y + 14, 7.5, solid(hex('#8CA4BE')));
  const bx = x + w * 0.5;
  const by = y + h * 0.46;
  c.line(bx - 10, by + 9, bx - 18, y + h, 1, WHITE);
  c.line(bx + 10, by + 9, bx + 18, y + h, 1, WHITE);
  c.fillPath(new PathBuilder().ellipse(bx, by, 22, 13), solid(CRIMSON));
  c.fillCircle(bx + 18, by - 2, 7, solid(GOLD));
  for (const [cx, cy, col] of [[0.34, 0.32, GOLD], [0.64, 0.28, GOLD], [0.38, 0.7, WHITE], [0.66, 0.68, CRIMSON]] as const) {
    c.fillCircle(x + w * cx, y + h * cy, 1.8, solid(col));
  }
  c.popClip();
}

function drawSceneFalklands(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#1B324B')], [0.6, hex('#2D5775')], [1, hex('#13334C')]]));
  const rx = x + w * 0.32;
  c.fillRect(rx - 15, y + h * 0.56, 30, 6, solid(hex('#D4802E')));
  c.line(rx - 10, y + h * 0.67, rx - 12, y + h, 2.2, hex('#7E91A3'));
  c.line(rx + 10, y + h * 0.67, rx + 12, y + h, 2.2, hex('#7E91A3'));
  c.fillPath(new PathBuilder().polygon([[rx - 5, y + h * 0.56], [rx, y + h * 0.2], [rx + 5, y + h * 0.56]]), solid(hex('#C9D4DF')));
  c.fillCircle(rx, y + h * 0.18, 2.6, solid(hex('#FFB74D')));
  c.fillRect(x, y + h * 0.76, w, h * 0.24, solid(hex('#174569')));
  c.line(x, y + h * 0.77, x + w, y + h * 0.77, 1.3, hex('#84BAD9'));
  const sx = x + w * 0.74;
  c.line(sx, y + h * 0.24, sx, y + h * 0.84, 1.8, GOLD);
  c.line(sx - 16, y + h * 0.38, sx + 16, y + h * 0.32, 1.8, GOLD);
  c.fillPath(new PathBuilder().polygon([[sx - 21, y + h * 0.58], [sx - 11, y + h * 0.58], [sx - 16, y + h * 0.38]]), solid(hex('#F2D58A')));
  c.fillPath(new PathBuilder().polygon([[sx + 11, y + h * 0.52], [sx + 21, y + h * 0.52], [sx + 16, y + h * 0.32]]), solid(hex('#F2D58A')));
  c.popClip();
}

function drawSceneLibertadores(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#0E1E2B')], [0.65, hex('#164B38')], [1, hex('#1E6B47')]]));
  for (const fx of [x + 24, x + w - 24] as const) {
    c.fillRect(fx - 7, y + 7, 14, 6, solid(hex('#FFF7CE')));
    c.fillPath(new PathBuilder().polygon([[fx - 7, y + 13], [fx + 7, y + 13], [fx + 22, y + h], [fx - 22, y + h]]), solid(hex('#FFF7CE', 35)));
  }
  c.line(x, y + h * 0.8, x + w, y + h * 0.8, 1.2, hex('#7CD9A3', 180));
  c.strokeRoundRect(x + w * 0.14, y + h * 0.45, w * 0.2, h * 0.38, 0, 1.6, WHITE);
  c.strokePath(new PathBuilder().arc(x + w * 0.39, y + h * 0.76, 28, 22, Math.PI * 1.15, Math.PI * 1.78), 1.3, GOLD, [3, 3]);
  c.fillCircle(x + w * 0.26, y + h * 0.56, 4, solid(WHITE));
  const tx = x + w * 0.75;
  c.fillRect(tx - 9, y + h * 0.76, 18, 6, solid(hex('#C48C28')));
  c.fillPath(new PathBuilder().polygon([[tx - 7, y + h * 0.35], [tx + 7, y + h * 0.35], [tx + 4, y + h * 0.76], [tx - 4, y + h * 0.76]]), solid(GOLD));
  c.fillCircle(tx, y + h * 0.3, 4.5, solid(hex('#FFE896')));
  c.popClip();
}

function drawSceneSouthAfrica(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#243E63')], [0.6, hex('#D99A5B')], [1, hex('#35613E')]]));
  c.fillPath(new PathBuilder().polygon([[x, y + h], [x, y + h * 0.66], [x + w * 0.38, y + h * 0.5], [x + w * 0.72, y + h * 0.62], [x + w, y + h * 0.52], [x + w, y + h]]), solid(hex('#2B5436')));
  const fx = x + w * 0.12;
  const fy = y + h * 0.28;
  c.fillRect(fx, fy, 56, 13, solid(CRIMSON));
  c.fillRect(fx, fy + 15, 56, 13, solid(BLUE));
  c.fillRect(fx + 18, fy + 10, 38, 7, solid(WHITE));
  c.fillPath(new PathBuilder().polygon([[fx, fy], [fx + 28, fy + 14], [fx, fy + 28]]), solid(GOLD));
  c.fillPath(new PathBuilder().polygon([[fx, fy + 2.5], [fx + 22, fy + 14], [fx, fy + 25.5]]), solid(hex('#141720')));
  c.strokePolyline([[fx + 2, fy + 1], [fx + 24, fy + 14], [fx + 56, fy + 14]], 4, GREEN);
  c.strokePolyline([[fx + 2, fy + 27], [fx + 24, fy + 14]], 4, GREEN);
  c.fillCircle(x + w * 0.76, y + h * 0.66, 8, solid(hex('#3D6B49')));
  c.fillPath(new PathBuilder().polygon([[x + w * 0.76, y + h * 0.28], [x + w * 0.76 + 5, y + h * 0.5], [x + w * 0.76 - 5, y + h * 0.5]]), solid(GOLD));
  c.popClip();
}

function drawSceneTiangong(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#060D1C')], [0.68, hex('#0F2344')], [1, hex('#2765A3')]]));
  for (const [fx, fy] of [[0.1,0.2],[0.24,0.34],[0.42,0.16],[0.64,0.24],[0.85,0.18],[0.9,0.46],[0.15,0.68]] as const) {
    c.fillCircle(x + w * fx, y + h * fy, 1.2, solid(WHITE));
  }
  c.fillCircle(x + w * 0.5, y + h + 115, 145, solid(hex('#1A5B94')));
  c.strokePath(new PathBuilder().circle(x + w * 0.5, y + h + 115, 145), 2.5, hex('#7FD8FF', 190));
  const cx = x + w * 0.5;
  const cy = y + h * 0.45;
  c.fillRect(cx - 24, cy - 3.5, 48, 7, solid(hex('#E3E8F0')));
  c.fillRect(cx - 7, cy - 9, 14, 18, solid(hex('#C5D0E0')));
  for (const wx of [cx - 52, cx + 26] as const) {
    c.fillRect(wx, cy - 17, 26, 11, solid(hex('#D8A236')));
    c.fillRect(wx, cy + 6, 26, 11, solid(hex('#D8A236')));
    c.line(wx + 13, cy - 17, wx + 13, cy + 17, 1.3, hex('#E3E8F0'));
  }
  c.fillCircle(cx + 28, cy, 4, solid(CRIMSON));
  c.fillCircle(cx - 28, cy, 3.8, solid(GREEN));
  c.popClip();
}

function drawSceneBlackFriday(c: Canvas2D, x: number, y: number, w: number, h: number, f: FontRenderer): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#0E2034')], [0.6, hex('#123D36')], [1, hex('#0C2B27')]]));
  // Ascending retail bar chart silhouette behind KPI
  for (let i = 0; i < 4; i++) {
    const bh = h * (0.2 + i * 0.14);
    c.fillRect(x + 10 + i * 16, y + h - bh - 4, 11, bh, solid(hex(i === 3 ? '#38B27B' : '#246A56', 190)));
  }
  // Shopping bag silhouette bottom-left
  const bx = x + 12;
  const by = y + h * 0.46;
  c.strokePath(new PathBuilder().arc(bx + 12, by, 7, 8, Math.PI, Math.PI * 2), 2.2, GOLD);
  c.fillRoundRect(bx, by, 24, 24, 2.5, solid(hex('#1D5E4C')));
  c.strokeRoundRect(bx, by, 24, 24, 2.5, 1.1, GOLD);
  // Prominent high-contrast $13.1B & +11.1% display metric inside scene
  c.fillRoundRect(x + w * 0.24, y + 19, w * 0.71, h - 24, 4, solid(hex('#0A192A', 225)));
  c.strokeRoundRect(x + w * 0.24, y + 19, w * 0.71, h - 24, 4, 1, GOLD);
  f.drawText(c, '$13.1B', x + w * 0.6, y + 26.5, 22, GOLD, { bold: true, align: 'center', cond: 0.95 });
  c.fillRoundRect(x + w * 0.34, y + 53.5, w * 0.51, 16, 3, solid(GREEN));
  f.drawText(c, '+11.1% YoY', x + w * 0.6, y + 56, 9.8, WHITE, { bold: true, align: 'center', cond: 0.95 });
  c.popClip();
}

function drawSceneGazaMSF(c: Canvas2D, x: number, y: number, w: number, h: number): void {
  c.pushClip(x, y, w, h);
  c.fillRect(x, y, w, h, linGrad(x, y, x, y + h, [[0, hex('#1B2233')], [0.65, hex('#46252B')], [1, hex('#2D1B22')]]));
  // White marked clinic building
  const bx = x + 12;
  const by = y + h * 0.36;
  c.fillRect(bx, by, w * 0.52, h * 0.64, solid(hex('#E9EDF2')));
  c.fillRect(bx, by, w * 0.52, 6, solid(NAVY));
  // Bold red MSF medical cross on facade
  const cx = bx + w * 0.26;
  const cy = by + h * 0.32;
  c.fillRect(cx - 3.5, cy - 11, 7, 22, solid(CRIMSON));
  c.fillRect(cx - 11, cy - 3.5, 22, 7, solid(CRIMSON));
  // Perimeter blast & smoke right beside compound
  c.fillCircle(x + w * 0.74, y + h * 0.54, h * 0.24, solid(hex('#3A363B', 220)));
  c.fillCircle(x + w * 0.79, y + h * 0.34, h * 0.2, solid(hex('#262328', 195)));
  c.fillCircle(x + w * 0.72, y + h * 0.74, h * 0.16, solid(hex('#EB6E2D', 225)));
  c.strokePolyline([[x + w * 0.88, y + 14], [x + w * 0.74, y + h * 0.62]], 1.4, hex('#FFB478', 210), [3, 2]);
  c.popClip();
}

// ---------- Verified Stories Data (48 Total Stories) ----------

const SUBMAP_CARDS: readonly CardStory[] = [
  {
    id: 3, status: 'CONFIRMED', topic: 'SCHOOL BLAST', region: 'S. ASIA · ASADABAD', regionColor: CRIMSON,
    headline: 'Afghan school blast kills 10, hurts 110',
    metric: '10 dead, 110 hurt:', summary: 'Interior Ministry count; explosives depot blew up',
    source: '≈05:00 UTC · Guardian · AP · AJ', drawScene: drawSceneAfghanistan,
  },
  {
    id: 4, status: 'CLAIM', topic: 'DRONE CLASH', region: 'RUS/UKR · MOSCOW / KYIV', regionColor: AMBER,
    headline: 'Russia: 1,246 drones; 10 dead in Ukraine',
    metric: '1,246 claimed:', summary: '400+ at Moscow; Kyiv power & water hit',
    source: '≈05:00 UTC · Reuters · KI · WaPo', drawScene: drawSceneDrones,
  },
  {
    id: 5, status: 'REPORTED', topic: 'AI CRYPTO', region: 'TECH/AI · GLOBAL / UK', regionColor: INDIGO,
    headline: 'AI crypto math leak sparks security fear',
    metric: 'Scott Aaronson:', summary: 'warns labs hold crypto math; RSA intact',
    source: 'Sat 28 Nov · Guardian · BBC', drawScene: drawSceneCrypto,
  },
];

const MID_ROW_CARDS: readonly CardStory[] = [
  {
    id: 6, status: 'CONFIRMED', topic: 'SEA RESCUES', region: 'EUROPE · CRETE', regionColor: TEAL,
    headline: '1,000+ migrants rescued off Crete & Gavdos',
    metric: '1,000+ landed:', summary: 'rescued from Libya boats; 2 dead',
    source: 'Sat 28 Nov · Reuters · AP', drawScene: drawSceneCrete,
  },
  {
    id: 7, status: 'REPORTED', topic: 'WEDDING HIT', region: 'SE ASIA · MOE BYE', regionColor: ORANGE,
    headline: 'Myanmar wedding hit kills 21, incl. 5 kids',
    metric: '21 dead:', summary: 'second strike hit Moe Bye rescuers',
    source: '≈12:00 UTC · AFP · Al Jazeera', drawScene: drawSceneMyanmar,
  },
  {
    id: 8, status: 'CONFIRMED', topic: 'UNITY OFFER', region: 'MID. EAST · JERUSALEM', regionColor: BLUE,
    headline: 'Netanyahu offers rival Eisenkot 1st PM',
    metric: 'Rotation offer:', summary: 'Eisenkot holds Dec 6 mandate; talks',
    source: '≈18:00 UTC · Guardian · CNN · ToI', drawScene: drawSceneJerusalem,
  },
  {
    id: 9, status: 'CONFIRMED', topic: 'M5.0 QUAKE', region: 'N. AMERICA · LOS ANGELES', regionColor: CRIMSON,
    headline: 'M5.0 quake shakes LA; 40+ aftershocks',
    metric: '40+ quakes:', summary: 'off Manhattan Beach; LAX glass hit',
    source: '17:30 UTC · USGS · Caltech', drawScene: drawSceneLAQuake,
  },
];

const LOWER_ROW_CARDS: readonly CardStory[] = [
  {
    id: 10, status: 'CONFIRMED', topic: '100th PARADE', region: 'N. AMERICA · NYC', regionColor: ORANGE,
    headline: 'Macy\'s 100th parade marches 2 days late',
    metric: 'First delay:', summary: 'in 100 yrs after >900k storm cuts',
    source: '13:30 UTC · CBS · CNN · AJ', drawScene: drawSceneMacys,
  },
  {
    id: 11, status: 'OFFICIAL', topic: 'SEA COURT', region: 'LATIN AM. · FALKLANDS', regionColor: GREEN,
    headline: 'Sea court rejects Falklands oil halt 18-3',
    metric: '18-3 ITLOS:', summary: 'lacks sovereignty reach; drilling stays',
    source: 'Sat 28 Nov · ITLOS · CNN', drawScene: drawSceneFalklands,
  },
  {
    id: 12, status: 'OFFICIAL', topic: 'FINAL 1-0', region: 'LATIN AM. · MONTEVIDEO', regionColor: GREEN,
    headline: 'Palmeiras win 4th Copa Libertadores 1-0',
    metric: '52\' header:', summary: 'Ramon Sosa beats Estudiantes',
    source: '20:00 UTC · FIFA.com · Reuters', drawScene: drawSceneLibertadores,
  },
  {
    id: 13, status: 'OFFICIAL', topic: 'STATE FUNERAL', region: 'AFRICA · E. CAPE', regionColor: GREEN,
    headline: 'South Africa buries Mlambo-Ngcuka, 71',
    metric: 'State funeral:', summary: 'ex-deputy pres. & UN Women chief',
    source: '≈08:00 UTC · Presidency · SAnews', drawScene: drawSceneSouthAfrica,
  },
];

const SPOTLIGHT_CARDS: readonly CardStory[] = [
  {
    id: 14, status: 'OFFICIAL', topic: 'ORBIT HANDOVER', region: 'SPACE · TIANGONG', regionColor: TEAL,
    headline: 'Tiangong handover; 1st foreign guest',
    metric: 'Zeeshan Ali:', summary: 'Pakistan astronaut set to return on Shenzhou-23 after joint work',
    source: 'Sat 28 Nov · CMSA · China Daily', drawScene: drawSceneTiangong,
  },
  {
    id: 15, status: 'CONFIRMED', topic: 'RECORD SALES', region: 'N. AMERICA · US RETAIL', regionColor: GREEN,
    headline: 'Black Friday hits $13.1B (+11.1% YoY)',
    metric: 'Adobe Analytics:', summary: 'topped $12.9B forecast on electronics, toys & gaming',
    source: 'Sat 28 Nov · Reuters · Adobe', drawScene: drawSceneBlackFriday,
  },
  {
    id: 16, status: 'CONFIRMED', topic: 'CLINIC HIT', region: 'MID. EAST · GAZA CITY', regionColor: CRIMSON,
    headline: 'MSF Gaza clinic strike kills 2; WHO condemns',
    metric: '2 guards killed:', summary: 'late Fri strike condemned Sat by WHO & UN; IDF alleges operatives',
    source: 'Sat 28 Nov · Reuters · WHO · UN · MSF', drawScene: drawSceneGazaMSF,
  },
];

const WIRE_COL1: readonly WireStory[] = [
  { id: 17, place: 'UK DWP', text: 'Cyber-attack takes portals offline', source: 'Guardian', color: INDIGO },
  { id: 18, place: 'Aden', text: 'Armed boarders seize & leave ship', source: 'UKMTO', color: ORANGE },
  { id: 19, place: 'Hormuz', text: 'Iran claims recon drone downed', source: 'MEE', color: AMBER },
  { id: 20, place: 'Riyadh', text: 'Coalition downs missile; Sanaa hit', source: 'AFP', color: CRIMSON },
  { id: 21, place: 'Saab/Ukr', text: 'Sweden Saab wins €450m radar deal', source: 'Saab', color: BLUE },
  { id: 22, place: 'Bryansk', text: 'Drone strikes bus in Klimovo; 9 hurt', source: 'Reuters', color: CRIMSON },
  { id: 23, place: 'W. Bank', text: 'Masked settlers attack utility crews', source: 'ToI', color: ORANGE },
  { id: 24, place: 'Sudan', text: 'Burhan warns neighbors over RSF', source: 'STrib', color: ORANGE },
];

const WIRE_COL2: readonly WireStory[] = [
  { id: 25, place: 'Donghae', text: 'S. Korea starts GW AI data hub', source: 'Chosun', color: INDIGO },
  { id: 26, place: 'France', text: '44,500 march on costs & rights', source: 'AFP', color: BLUE },
  { id: 27, place: 'Paris', text: '8 nations urge PA polls by Q1 2027', source: 'ANI', color: BLUE },
  { id: 28, place: 'Algeria', text: '34.52% turnout in local council vote', source: 'ANIE', color: BLUE },
  { id: 29, place: 'Nigeria', text: 'INEC tests BVAS across 36 states', source: 'Channels', color: BLUE },
  { id: 30, place: 'Tbilisi', text: 'Thousands rally 2 yrs after EU freeze', source: 'JAM', color: ORANGE },
  { id: 31, place: 'Tirana', text: 'Student protest clashes hurt dozens', source: 'AP', color: CRIMSON },
  { id: 32, place: 'Sarawak', text: 'GPS takes 29/82 seats unopposed', source: 'CNA', color: BLUE },
];

const WIRE_COL3: readonly WireStory[] = [
  { id: 33, place: 'Kamchatka', text: 'Deep M6.7 quake; no tsunami', source: 'USGS', color: GREEN },
  { id: 34, place: 'US Grid', text: 'Recovery after >900k storm cuts', source: 'CTV', color: ORANGE },
  { id: 35, place: 'US Travel', text: 'Thousands of flights storm-delayed', source: 'AJ', color: ORANGE },
  { id: 36, place: 'Wyoming', text: 'Rockies snow forecast up to ~20 in', source: 'NWS', color: TEAL },
  { id: 37, place: 'Vietnam', text: 'Quang Ngai floods hit ~1,700 homes', source: 'VnExp', color: TEAL },
  { id: 38, place: 'Peru/Ecu', text: 'El Nino storms flood Piura deep', source: 'Guardian', color: TEAL },
  { id: 39, place: 'Honduras', text: 'Ravine bus crash kills 9, hurts 28', source: 'Tuko', color: CRIMSON },
  { id: 40, place: 'Dili', text: 'Timor-Leste marks 51 yrs indep.', source: 'Tatoli', color: GREEN },
];

const WIRE_COL4: readonly WireStory[] = [
  { id: 41, place: 'Qatar F1', text: 'Russell takes pole (Mercedes 1-2)', source: 'F1.com', color: GREEN },
  { id: 42, place: 'London', text: 'All Blacks beat England 26-8', source: 'AB', color: GREEN },
  { id: 43, place: 'Bologna', text: 'Davis Cup: Spain beat GB 2-0', source: 'LTA', color: GREEN },
  { id: 44, place: 'Man Utd', text: 'Brentford stun United 4-0 away', source: 'BFC', color: GREEN },
  { id: 45, place: 'Columbus', text: 'Ohio State rout Michigan 45-0', source: 'AP', color: GREEN },
  { id: 46, place: 'Christchurch', text: 'Test Day 2: Ind 116/6 vs NZ 356', source: 'ICC', color: GREEN },
  { id: 47, place: 'Geneva', text: 'World Chess: Gukesh-Sindarov 2-2', source: 'FIDE', color: GREEN },
  { id: 48, place: 'Tokyo/Saly', text: 'Malinin 9th GP; Senegal 4-2', source: 'Guard./CAF', color: GREEN },
];

function drawInlineSummary(
  c: Canvas2D,
  f: FontRenderer,
  metric: string,
  summary: string,
  rx: number,
  bodyY: number,
  maxW: number,
  metricColor: RGBA,
  footerLineY: number,
): void {
  const mW = f.drawText(c, metric, rx, bodyY, 8.2, metricColor, { bold: true, cond: 0.94 });
  const firstSpace = maxW - mW;
  const words = summary.trim().split(/\s+/);
  let line1 = '';
  let used = 0;
  for (let wi = 0; wi < words.length; wi++) {
    const cand = line1 ? `${line1} ${words[wi]!}` : words[wi]!;
    if (f.measure(cand, 8.1, false, false, false, 0.93) <= firstSpace) {
      line1 = cand;
      used = wi + 1;
    } else break;
  }
  if (line1) f.drawText(c, ` ${line1}`, rx + mW, bodyY, 8.1, INK_2, { cond: 0.93 });
  const rem = words.slice(used).join(' ');
  if (rem && bodyY + 10.2 < footerLineY - 8) {
    const remLines = f.wrapText(rem, maxW, 8.1, false, false, false, 0.93);
    const maxRem = bodyY + 20.5 < footerLineY - 8 ? 2 : 1;
    for (let ri = 0; ri < Math.min(maxRem, remLines.length); ri++) {
      f.drawText(c, remLines[ri]!, rx, bodyY + (ri + 1) * 10.0, 8.1, INK_2, { cond: 0.93 });
    }
  }
}

function drawDispatchCard(c: Canvas2D, f: FontRenderer, st: CardStory, cx: number, cy: number, cardW: number, cardH: number, sceneH: number, hSize: number): void {
  c.fillRect(cx, cy, cardW, cardH, solid(CARD_BG));
  c.strokeRoundRect(cx, cy, cardW, cardH, 0, 1, RULE);

  st.drawScene(c, cx + 1, cy + 1, cardW - 2, sceneH, f);
  drawPinCircle(c, f, cx + 11, cy + 10.5, 6.6, st.id, st.id === 14 ? TEAL : NAVY, WHITE);
  drawBadge(c, f, cx + 21, cy + 4, st.status, statusColor(st.status), WHITE, 6.5);
  const tw = f.measure(st.topic, 6.5, true, false, false, 0.94) + 9;
  drawBadge(c, f, cx + cardW - tw - 4, cy + 4, st.topic, NAVY, WHITE, 6.5);

  f.drawText(c, st.region, cx + 6, cy + sceneH + 3, 7.3, st.regionColor, { bold: true, cond: 0.94 });
  const hLines = f.wrapText(st.headline, cardW - 12, hSize, true, false, false, 0.96).slice(0, 2);
  const hPitch = hSize + 1.4;
  for (let li = 0; li < hLines.length; li++) {
    f.drawText(c, hLines[li]!, cx + 6, cy + sceneH + 12 + li * hPitch, hSize, INK, { bold: true, cond: 0.96 });
  }

  const bodyY = cy + sceneH + 13.5 + hLines.length * hPitch;
  const footerLineY = cy + cardH - 14;
  if (bodyY + 8 <= footerLineY - 1) {
    drawInlineSummary(c, f, st.metric, st.summary, cx + 6, bodyY, cardW - 12, st.regionColor, footerLineY);
  }

  c.line(cx + 6, footerLineY, cx + cardW - 6, footerLineY, 0.6, hex('#E2DAC8'));
  f.drawText(c, st.source, cx + 6, cy + cardH - 11.2, 7.2, SLATE, { cond: 0.93 });
}

function drawSplitCard(c: Canvas2D, f: FontRenderer, st: CardStory, cx: number, cy: number, cardW: number, cardH: number, sceneW: number, hSize: number): void {
  c.fillRect(cx, cy, cardW, cardH, solid(CARD_BG));
  c.strokeRoundRect(cx, cy, cardW, cardH, 0, 1, RULE);

  const sx = cx + 3;
  const sy = cy + 3;
  const sh = cardH - 6;
  st.drawScene(c, sx, sy, sceneW, sh, f);
  const pinFill = st.id === 15 ? GREEN : st.id === 16 ? CRIMSON : st.id === 14 ? TEAL : NAVY;
  const pinRing = st.id === 15 ? GOLD : WHITE;
  drawPinCircle(c, f, sx + 10, sy + 10, 6.6, st.id, pinFill, pinRing);
  drawBadge(c, f, sx + 20, sy + 3.5, st.status, statusColor(st.status), WHITE, 6.3);

  const rx = sx + sceneW + 6;
  const rw = cardW - sceneW - 14;
  f.drawText(c, st.region, rx, cy + 4.5, 7.2, st.regionColor, { bold: true, cond: 0.94 });
  const tw = f.measure(st.topic, 6.3, true, false, false, 0.94) + 8;
  drawBadge(c, f, cx + cardW - tw - 4, cy + 3.5, st.topic, NAVY, st.id === 15 ? GOLD : WHITE, 6.3);

  const hLines = f.wrapText(st.headline, rw, hSize, true, false, false, 0.96).slice(0, 2);
  const hPitch = hSize + 1.4;
  for (let li = 0; li < hLines.length; li++) {
    f.drawText(c, hLines[li]!, rx, cy + 16.5 + li * hPitch, hSize, INK, { bold: true, cond: 0.96 });
  }

  const bodyY = cy + 18 + hLines.length * hPitch;
  const footerLineY = cy + cardH - 14;
  if (bodyY + 8 <= footerLineY - 1) {
    drawInlineSummary(c, f, st.metric, st.summary, rx, bodyY, rw, st.regionColor, footerLineY);
  }

  c.line(rx, footerLineY, cx + cardW - 6, footerLineY, 0.6, hex('#E2DAC8'));
  f.drawText(c, st.source, rx, cy + cardH - 11.2, 7.2, SLATE, { cond: 0.93 });
}

// ---------- Asymmetric Atlas-First Broadsheet Composition ----------

function buildBroadsheet(): Buffer {
  const c = new Canvas2D(WIDTH, HEIGHT, PAPER);
  const f = new FontRenderer();

  // ZONE 1: Masthead + Ear Boxes + 12 Region Pills
  c.fillRect(12, 6, 1000, 15, solid(NAVY));
  f.drawText(c, 'THE WORLD CHRONICLE · SPECIAL EDITION', 19, 7.8, 9.8, GOLD, { bold: true });
  f.drawText(
    c,
    '48 VERIFIED STORIES · 12 REGIONS · 26 FIELDS · 16 DRAWN SCENES · SAT 28 NOV 2026 ONLY',
    1005,
    8.2,
    9.1,
    hex('#ECE6D8'),
    { bold: true, align: 'right', cond: 0.94 },
  );

  // Left & Right Ear Boxes
  c.fillRect(12, 23, 128, 33, solid(CARD_BG));
  c.strokeRoundRect(12, 23, 128, 33, 0, 1, RULE);
  drawBadge(c, f, 18, 26, '24H UTC WINDOW', CRIMSON, WHITE, 6.7);
  f.drawText(c, '00:00 - 24:00 UTC', 18, 42, 8.3, INK, { bold: true, cond: 0.94 });

  c.fillRect(884, 23, 128, 33, solid(CARD_BG));
  c.strokeRoundRect(884, 23, 128, 33, 0, 1, RULE);
  drawBadge(c, f, 890, 26, 'PRIMARY SOURCES', NAVY, GOLD, 6.7);
  f.drawText(c, 'Markets Closed Sat.', 890, 42, 8.3, INK_2, { bold: true, cond: 0.94 });

  // Giant Centered Serif Masthead + Summary Deck
  f.drawText(c, 'Saturday, 28 November 2026', 512, 21.5, 34, INK, { bold: true, serif: true, align: 'center' });
  f.drawText(
    c,
    'Taiwan keeps Taipei & passes 61.99% nuclear vote · Victoria ousts Labor · Black Friday $13.1B · Afghan blast · Gaza MSF strike',
    512,
    56.5,
    9.8,
    INK_2,
    { italic: true, align: 'center', cond: 0.95 },
  );

  // 12 Region Diversity Pills (48 total)
  const regionPills: readonly [string, RGBA][] = [
    ['N. AMERICA 6', CRIMSON],
    ['LATIN AM. 4', GREEN],
    ['EUROPE 6', BLUE],
    ['RUS/UKR 4', AMBER],
    ['MID. EAST 7', ORANGE],
    ['AFRICA 4', hex('#6E5B1C')],
    ['S. ASIA 2', CRIMSON],
    ['E. ASIA 5', BLUE],
    ['SE ASIA 4', ORANGE],
    ['OCEANIA 2', TEAL],
    ['TECH/AI 3', INDIGO],
    ['SPACE 1', hex('#1F4E78')],
  ];
  let px = 12;
  const pillY = 70;
  const totalPillsW = regionPills.reduce((acc, [lbl]) => acc + Math.ceil(f.measure(lbl, 7.1, true, false, false, 0.94) + 9), 0);
  const pillGap = (1000 - totalPillsW) / (regionPills.length - 1);
  for (const [lbl, col] of regionPills) {
    const pw = drawBadge(c, f, px, pillY, lbl, col, WHITE, 7.1);
    px += pw + pillGap;
  }
  c.line(12, 84.5, 1012, 84.5, 1.4, NAVY);
  c.line(12, 86.8, 1012, 86.8, 0.8, CRIMSON);

  // ZONE 2: Asymmetric Upper Front Page (y = 89..410)
  // Left Election Column (x = 12..354, width = 342)
  const heroX = 12;
  const heroW = 342;
  const heroY = 89;
  const heroH = 207;
  c.fillRect(heroX, heroY, heroW, heroH, solid(CARD_BG));
  c.strokeRoundRect(heroX, heroY, heroW, heroH, 0, 1, RULE);
  f.drawText(c, '1 · E. ASIA · TAIPEI · VOTE & ENERGY', heroX + 6, heroY + 4, 7.6, BLUE, { bold: true, cond: 0.94 });
  drawBadge(c, f, heroX + heroW - 56, heroY + 2.5, 'CONFIRMED', BLUE, WHITE, 6.6);

  const taiX = heroX + 4;
  const taiY = heroY + 15.5;
  const taiW = heroW - 8;
  const taiH = 51;
  drawSceneTaipei(c, taiX, taiY, taiW, taiH);
  drawPinCircle(c, f, taiX + 11, taiY + 10.5, 7.0, 1, CRIMSON, GOLD);
  drawBadge(c, f, taiX + taiW - 60, taiY + 3.5, 'LOCAL VOTE', NAVY, GOLD, 6.6);
  c.fillRect(taiX, taiY + taiH, taiW, 12, solid(NAVY));
  f.drawText(c, '33 Chinese jets & 8 warships tracked near Taiwan (24h)', taiX + 5, taiY + taiH + 1.6, 7.3, WHITE, { bold: true, cond: 0.94 });

  // Large Lead Headline legible at 300px
  f.drawText(c, 'KMT holds 11; DPP hits 10;', heroX + 6, heroY + 81, 19.2, INK, { bold: true, cond: 0.96 });
  f.drawText(c, '61.99% nuclear vote passes', heroX + 6, heroY + 102, 19.2, INK, { bold: true, cond: 0.96 });

  // 22-seat Waffle Grid
  f.drawText(c, '22 CITIES & COUNTIES: KMT 11 (-3) · IND 1 · DPP 10 (+5)', heroX + 6, heroY + 123, 7.3, SLATE, { bold: true, cond: 0.94 });
  const sqS = 11.8;
  const sqG = 2.95;
  for (let i = 0; i < 22; i++) {
    c.fillRoundRect(heroX + 6 + i * (sqS + sqG), heroY + 132.5, sqS, 9.5, 1.5, solid(i < 11 ? BLUE : i === 11 ? SLATE : GREEN));
  }
  // Taipei Mayor Vote Bar
  const bW = heroW - 12;
  c.fillRoundRect(heroX + 6, heroY + 145, bW * 0.54, 13.5, 2, solid(BLUE));
  c.fillRoundRect(heroX + 6 + bW * 0.54 + 1.5, heroY + 145, bW * 0.46 - 1.5, 13.5, 2, solid(GREEN));
  f.drawText(c, 'Chiang (KMT): 53.7%', heroX + 10, heroY + 147.2, 8.2, WHITE, { bold: true, cond: 0.94 });
  f.drawText(c, 'Shen (DPP): 45.7%', heroX + 6 + bW - 4, heroY + 147.2, 8.2, WHITE, { bold: true, align: 'right', cond: 0.94 });

  // Referendum No. 22 Nuclear Bar
  c.fillRoundRect(heroX + 6, heroY + 161.5, bW, 13, 2, solid(hex('#DED8CA')));
  c.fillRoundRect(heroX + 6, heroY + 161.5, bW * 0.62, 13, 2, solid(AMBER));
  f.drawText(c, 'Ref. 22 Nuclear: 61.99% YES (≈7.4M)', heroX + 10, heroY + 163.7, 7.8, WHITE, { bold: true, cond: 0.94 });
  f.drawText(c, 'PASSED', heroX + 6 + bW - 4, heroY + 163.7, 7.8, GREEN, { bold: true, align: 'right', cond: 0.94 });

  f.drawText(c, 'Unofficial count: DPP flips Taichung & 5 posts from KMT.', heroX + 6, heroY + 178, 7.8, INK_2, { cond: 0.94 });
  c.line(heroX + 6, heroY + 192, heroX + heroW - 6, heroY + 192, 0.6, hex('#E2DAC8'));
  f.drawText(c, '08:00 UTC polls close · Focus Taiwan/CNA · Reuters · AP', heroX + 6, heroY + 195, 7.3, SLATE, { cond: 0.94 });

  // #2 Victoria Horizontal Split Feature Card (y = 301..410, height = 109)
  const vicY = 301;
  const vicH = 109;
  c.fillRect(heroX, vicY, heroW, vicH, solid(CARD_BG));
  c.strokeRoundRect(heroX, vicY, heroW, vicH, 0, 1, RULE);
  drawSceneVictoria(c, heroX + 4, vicY + 4, 96, vicH - 8);
  drawPinCircle(c, f, heroX + 14, vicY + 14, 6.8, 2, NAVY, WHITE);
  drawBadge(c, f, heroX + 24, vicY + 7, 'CONFIRMED', BLUE, WHITE, 6.4);
  const vx = heroX + 106;
  const vw = heroW - 112;
  f.drawText(c, 'OCEANIA · MELBOURNE', vx, vicY + 5.5, 7.4, BLUE, { bold: true, cond: 0.94 });
  drawBadge(c, f, vx + vw - 50, vicY + 3.5, 'LABOR OUT', NAVY, GOLD, 6.4);
  const vLines = f.wrapText('Coalition ousts Labor after 12 yrs in Victoria', vw, 15.8, true, false, false, 0.96).slice(0, 2);
  for (let i = 0; i < vLines.length; i++) {
    f.drawText(c, vLines[i]!, vx, vicY + 17.5 + i * 17.2, 15.8, INK, { bold: true, cond: 0.96 });
  }
  const vbY = vicY + 18 + vLines.length * 17.2;
  f.drawText(c, 'Jess Wilson, 36,', vx, vbY, 8.2, BLUE, { bold: true, cond: 0.94 });
  const vicSum = f.wrapText('1st elected female premier; Carroll loses seat.', vw, 8.0, false, false, false, 0.93);
  f.drawText(c, vicSum[0] ?? '', vx, vbY + 10.2, 8.0, INK_2, { cond: 0.93 });
  c.line(vx, vicY + vicH - 14.5, vx + vw, vicY + vicH - 14.5, 0.6, hex('#E2DAC8'));
  f.drawText(c, '09:30 UTC · ABC · Guardian · FT', vx, vicY + vicH - 11.5, 7.2, SLATE, { cond: 0.94 });

  // Right Centerpiece: Giant Dark-Atlas World Map (x = 360..848) + KPI Sidebar (x = 854..1012)
  drawDarkAtlasMap(c, f, 360, 89, 488, 185);

  const kpiX = 854;
  const kpiW = 158;
  const kpiY = 89;
  const kpiH = 185;
  c.fillRect(kpiX, kpiY, kpiW, kpiH, solid(NAVY));
  c.strokeRoundRect(kpiX, kpiY, kpiW, kpiH, 0, 1, hex('#2D4B73'));
  c.fillRect(kpiX, kpiY, kpiW, 16, solid(hex('#1B3454')));
  f.drawText(c, 'DAY IN NUMBERS', kpiX + kpiW * 0.5, kpiY + 3, 9.0, GOLD, { bold: true, align: 'center' });

  const kpis: readonly [string, string, RGBA][] = [
    ['$13.1B', 'US Black Friday (+11.1%)', GOLD],
    ['1,246', 'drones claimed (Russia)', hex('#F6AD55')],
    ['61.99%', 'Taiwan nuclear YES', hex('#68D391')],
    ['M6.7 / M5.0', 'Kamchatka & LA quakes', hex('#FC8181')],
    ['44,500', 'French protesters', hex('#63B3ED')],
    ['34.52%', 'Algeria local turnout', hex('#81E6D9')],
  ];
  for (let ki = 0; ki < kpis.length; ki++) {
    const [val, lbl, col] = kpis[ki]!;
    const ky = kpiY + 19 + ki * 27.4;
    if (ki > 0) c.line(kpiX + 8, ky - 1.8, kpiX + kpiW - 8, ky - 1.8, 0.6, hex('#284366'));
    f.drawText(c, val, kpiX + 9, ky, 14.8, col, { bold: true, cond: 0.95 });
    f.drawText(c, lbl, kpiX + 9, ky + 15.2, 7.6, hex('#CBD5E1'), { cond: 0.94 });
  }

  // 3 Vertical Feature Cards Below Map (#3, #4, #5)
  for (let i = 0; i < SUBMAP_CARDS.length; i++) {
    drawDispatchCard(c, f, SUBMAP_CARDS[i]!, 360 + i * 220, 279, 212, 131, 34, 15.4);
  }

  // ZONE 3: Row A (4 cards #6-#9) + Plotted 24H UTC Spine + Row B (4 cards #10-#13) + Row C (3 Split Cards #14-#16)
  for (let i = 0; i < MID_ROW_CARDS.length; i++) {
    drawDispatchCard(c, f, MID_ROW_CARDS[i]!, 12 + i * 252, 415, 244, 114, 32, 15.8);
  }

  // Plotted 24H UTC Chronology Spine (y = 533..559)
  const spY = 533;
  c.fillRect(12, spY, 1000, 26, solid(BAND_BG));
  c.strokeRoundRect(12, spY, 1000, 26, 0, 1, NAVY);
  c.fillRect(12, spY, 92, 26, solid(NAVY));
  f.drawText(c, '24H UTC', 58, spY + 3, 9.2, GOLD, { bold: true, align: 'center' });
  f.drawText(c, 'CHRONOLOGY', 58, spY + 14, 7.4, WHITE, { bold: true, align: 'center', cond: 0.92 });

  const axX0 = 122;
  const axX1 = 996;
  const axY = spY + 13;
  c.line(axX0, axY, axX1, axY, 1.3, NAVY);
  for (let hr = 0; hr <= 24; hr += 4) {
    const hxPos = axX0 + (hr / 24) * (axX1 - axX0);
    c.line(hxPos, axY - 2.5, hxPos, axY + 2.5, 1, NAVY);
    if (hr === 0) {
      f.drawText(c, '00:00', hxPos - 2, axY + 4, 6.6, SLATE, { bold: true, align: 'left' });
    } else if (hr === 24) {
      f.drawText(c, '24:00', hxPos + 4, axY + 4, 6.6, SLATE, { bold: true, align: 'right' });
    }
  }
  const timeNodes: readonly [number, string, boolean, RGBA][] = [
    [5.0, '05:00 Kunar/Drones', true, CRIMSON],
    [6.5, '06:30 Aden', false, ORANGE],
    [8.0, '08:00 Taiwan/SA', true, BLUE],
    [9.5, '09:30 Victoria', false, BLUE],
    [12.0, '12:00 Moe Bye', true, ORANGE],
    [13.3, '13:15 M6.7/Macy\'s', false, TEAL],
    [14.2, '≈14:00 $13.1B', true, GREEN],
    [17.3, '17:30 LA M5.0', false, CRIMSON],
    [18.2, '18:00 Unity', true, BLUE],
    [19.1, '19:00 Algeria', false, TEAL],
    [20.2, '20:00 Final', true, GREEN],
  ];
  for (const [hr, lbl, above, col] of timeNodes) {
    const nx = axX0 + (hr / 24) * (axX1 - axX0);
    c.fillCircle(nx, axY, 3.0, solid(col));
    c.fillCircle(nx, axY, 1.2, solid(WHITE));
    f.drawText(c, lbl, nx, above ? spY + 2.0 : spY + 17.5, 6.9, INK, { bold: true, align: 'center', cond: 0.92 });
  }

  // Row B: 4 Wide Cards (#10 - #13)
  for (let i = 0; i < LOWER_ROW_CARDS.length; i++) {
    drawDispatchCard(c, f, LOWER_ROW_CARDS[i]!, 12 + i * 252, 563, 244, 114, 32, 15.8);
  }

  // Row C: 3 Spotlight Horizontal Split Cards (#14 Tiangong, #15 Black Friday $13.1B, #16 MSF Gaza)
  for (let i = 0; i < SPOTLIGHT_CARDS.length; i++) {
    drawSplitCard(c, f, SPOTLIGHT_CARDS[i]!, 12 + i * 336, 681, 328, 102, 106, 16.0);
  }

  // ZONE 4: 4-Column Global Wire Digest (#17 - #48)
  const wY = 787;
  const wH = 180;
  c.fillRect(12, wY, 1000, wH, solid(CARD_BG));
  c.strokeRoundRect(12, wY, 1000, wH, 0, 1, RULE);
  c.fillRect(12, wY, 1000, 17, solid(NAVY));
  f.drawText(c, 'GLOBAL WIRE DIGEST', 20, wY + 3.2, 9.6, GOLD, { bold: true });
  f.drawText(c, '32 MORE VERIFIED STORIES ON SAT 28 NOV 2026 · EVERY ITEM DATED & ATTRIBUTED', 1004, wY + 3.8, 8.2, hex('#DCE3ED'), { align: 'right', cond: 0.94 });

  const wireCols = [
    { title: 'CONFLICT, CYBER & MARITIME', items: WIRE_COL1 },
    { title: 'POLITICS, TECH & PROTEST', items: WIRE_COL2 },
    { title: 'DISASTERS, WEATHER & SOCIETY', items: WIRE_COL3 },
    { title: 'GLOBAL SPORT', items: WIRE_COL4 },
  ] as const;
  const colW = 247;
  for (let ci = 0; ci < wireCols.length; ci++) {
    const col = wireCols[ci]!;
    const cx = 16 + ci * (colW + 2);
    if (ci > 0) c.line(cx - 2, wY + 20, cx - 2, wY + wH - 4, 0.7, RULE);
    f.drawText(c, col.title, cx + 2, wY + 20.5, 7.8, CRIMSON, { bold: true, cond: 0.94 });
    c.line(cx + 2, wY + 30.5, cx + colW - 4, wY + 30.5, 0.7, hex('#DDD5C3'));

    const pitch = 18.2;
    for (let ii = 0; ii < col.items.length; ii++) {
      const it = col.items[ii]!;
      const iy = wY + 33.5 + ii * pitch;
      c.fillCircle(cx + 4, iy + 5.2, 2.2, solid(it.color));
      const nw = f.drawText(c, String(it.id), cx + 8.5, iy + 0.2, 8.2, it.color, { bold: true, cond: 0.91 });
      const pw = f.drawText(c, ` ${it.place}`, cx + 8.5 + nw, iy + 0.2, 8.2, INK, { bold: true, cond: 0.91 });
      const txStart = cx + 10.5 + nw + pw;
      const bodyStr = `${it.text} `;
      const bw = f.drawText(c, bodyStr, txStart, iy + 0.4, 7.8, INK_2, { cond: 0.89 });
      f.drawText(c, `(${it.source})`, txStart + bw, iy + 0.4, 7.5, SLATE, { cond: 0.88 });
    }
  }

  // ZONE 5: Date Verification Strip + Status Legend
  const fY = 970;
  c.fillRect(12, fY, 1000, 32, solid(BAND_BG));
  c.strokeRoundRect(12, fY, 1000, 32, 0, 1, RULE);
  drawBadge(c, f, 16, fY + 3, 'DATE CHECK', CRIMSON, WHITE, 7.1);
  f.drawText(
    c,
    'All 48 stories occurred or were first reported on Sat 28 Nov 2026. Excluded: Fri 27 Nov (US trade deficit $149.5B · WHO measles · Makkah Alliance · Nizhyn · German budget)',
    78,
    fY + 4.5,
    7.8,
    INK_2,
    { cond: 0.94 },
  );
  f.drawText(
    c,
    'Thu 26 Nov (UK Strategic Reserve 100k letters · Sinbaungwe strike) · Fri 20 Nov (Virginia measles) · Sun 22 Nov (COP31 collapse) · Sun 29 Nov (Sirik boat · Spain vote · Davis Cup final). Sat markets closed.',
    16,
    fY + 18,
    7.7,
    SLATE,
    { cond: 0.94 },
  );

  const lY = 1004;
  let lx = 14;
  const legendItems: readonly [VerifyStatus, string][] = [
    ['OFFICIAL', 'authority / court / space agency'],
    ['CONFIRMED', '2+ independent outlets'],
    ['REPORTED', 'witnesses / single outlet'],
    ['CLAIM', 'one side, unverified'],
  ];
  for (const [st, desc] of legendItems) {
    const bw = drawBadge(c, f, lx, lY + 1.5, st, statusColor(st), WHITE, 7.0);
    const dw = f.drawText(c, ` ${desc}`, lx + bw, lY + 3.5, 8.0, INK_2, { cond: 0.94 });
    lx += bw + dw + 14;
  }
  f.drawText(c, 'Original vector art, atlas & charts · Sat 28 Nov 2026', 1008, lY + 3.5, 8.0, SLATE, { align: 'right', cond: 0.94 });

  return encodePNG(c);
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
const png = buildBroadsheet();
if (png.length > 1048576) {
  throw new Error(`entry.png exceeds 1 MiB limit: ${png.length} bytes`);
}
writeFileSync(join(outDir, 'entry.png'), png);
console.log(`Generated entry.png (${png.length} bytes, ${WIDTH}x${HEIGHT})`);
