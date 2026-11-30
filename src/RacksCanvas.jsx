import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HALF_W } from './racks.mjs';

// Canvas cannot read CSS variables; these match styles.css.
const PAL = { panel: '#171e1a', rule: '#303c34', muted: '#a0b1a5', fg: '#d6e1da', bg: '#101513', ok: '#7fd49a', accent: '#e8b86a' };
const HOME = { yaw: -0.65, pitch: 0.55, zoom: 1 };

// Axonometric camera. y is up, x/z are the floor.
function projector(scene, view, scale, ox, oy) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), sp = Math.sin(view.pitch), cp = Math.cos(view.pitch);
  const mid = scene.width / 2 - HALF_W;
  return (x, y, z) => {
    const X = (x - mid) * cy - z * sy, Z = (x - mid) * sy + z * cy;
    return { x: ox + X * scale, y: oy + Z * scale * sp - y * scale * cp, d: Z };
  };
}

// Every corner the drawing can touch, so the fit does not depend on hand-tuned constants.
function extents(scene, P) {
  const pts = [];
  for (const p of scene.plates) {
    for (const [x, z] of [[p.x, p.z], [p.x + p.w, p.z], [p.x + p.w, p.z + p.d], [p.x, p.z + p.d]]) pts.push(P(x, 0, z));
    pts.push(P(p.x, 0, p.z + p.d + 0.75));
  }
  for (const r of scene.racks) { pts.push(P(r.x, r.hh + 0.4, r.z)); pts.push(P(r.x, 0, r.z)); }
  return { x0: Math.min(...pts.map(p => p.x)), x1: Math.max(...pts.map(p => p.x)), y0: Math.min(...pts.map(p => p.y)), y1: Math.max(...pts.map(p => p.y)) };
}

function draw(ctx, w, h, scene, view) {
  ctx.clearRect(0, 0, w, h);
  const boxes = [];
  if (!scene.racks.length) return boxes;
  const probe = extents(scene, projector(scene, view, 1, 0, 0));
  const scale = Math.min((w - 80) / Math.max(1, probe.x1 - probe.x0), (h - 90) / Math.max(1, probe.y1 - probe.y0)) * view.zoom;
  const P = projector(scene, view, scale, w / 2 - (probe.x0 + probe.x1) / 2 * scale, h / 2 - (probe.y0 + probe.y1) / 2 * scale);
  const quad = corners => {
    ctx.beginPath();
    corners.forEach((c, i) => { const p = P(c[0], c[1], c[2]); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
    ctx.closePath();
  };
  const seg = (ax, az, bx, bz) => { const a = P(ax, 0, az), b = P(bx, 0, bz); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };

  // Halls: a floor slab, a light grid, and the hall name on the near edge.
  for (const p of scene.plates) {
    quad([[p.x, 0, p.z], [p.x + p.w, 0, p.z], [p.x + p.w, 0, p.z + p.d], [p.x, 0, p.z + p.d]]);
    ctx.fillStyle = PAL.panel; ctx.fill();
    ctx.strokeStyle = PAL.rule; ctx.lineWidth = 1; ctx.stroke();
    for (let gx = p.x + scene.step; gx < p.x + p.w; gx += scene.step) seg(gx, p.z, gx, p.z + p.d);
    for (let gz = p.z + scene.step; gz < p.z + p.d; gz += scene.step) seg(p.x, gz, p.x + p.w, gz);
    const lb = P(p.x + 0.15, 0, p.z + p.d + 0.55);
    ctx.fillStyle = PAL.muted; ctx.font = '600 13px ui-monospace, monospace'; ctx.textAlign = 'left';
    ctx.fillText(p.name, lb.x, lb.y);
  }

  // Painter's algorithm over whole boxes: farthest rack first.
  const order = scene.racks.map(r => ({ r, d: P(r.x, 0, r.z).d })).sort((a, b) => a.d - b.d);
  for (const { r } of order) {
    const { x, z, hh: hgt } = r;
    const base = r.none ? 'hsl(210 8% 55%)' : `hsl(${Math.round(200 - 180 * r.t)} 70% 55%)`;
    quad([[x - HALF_W - .12, 0.001, z - HALF_W - .12], [x + HALF_W + .12, 0.001, z - HALF_W - .12], [x + HALF_W + .12, 0.001, z + HALF_W + .12], [x - HALF_W - .12, 0.001, z + HALF_W + .12]]);
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill();
    const wall = (x1, z1, x2, z2, shade, front) => {
      const pts = [P(x1, 0, z1), P(x2, 0, z2), P(x2, hgt, z2), P(x1, hgt, z1)];
      return { pts, depth: pts.reduce((s, p) => s + p.d, 0) / 4, shade, a: [x1, z1], b: [x2, z2], front: !!front };
    };
    const walls = [
      wall(x - HALF_W, z - HALF_W, x + HALF_W, z - HALF_W, .55), wall(x + HALF_W, z - HALF_W, x + HALF_W, z + HALF_W, .74),
      wall(x + HALF_W, z + HALF_W, x - HALF_W, z + HALF_W, .92, true), wall(x - HALF_W, z + HALF_W, x - HALF_W, z - HALF_W, .66),
    ].sort((a, b) => a.depth - b.depth);
    ctx.fillStyle = base;
    for (const f of walls) {
      ctx.beginPath(); f.pts.forEach((pt, i) => i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)); ctx.closePath();
      ctx.fill(); ctx.globalAlpha = 1 - f.shade; ctx.fillStyle = '#000'; ctx.fill(); ctx.globalAlpha = 1; ctx.fillStyle = base;
      // Vent slots, and two status LEDs on the door, so the box reads as a server.
      ctx.strokeStyle = 'rgba(0,0,0,.4)'; ctx.lineWidth = 1;
      const along = (t, yv) => P(f.a[0] + (f.b[0] - f.a[0]) * t, yv, f.a[1] + (f.b[1] - f.a[1]) * t);
      for (let yv = 0.16; yv < hgt - 0.08; yv += 0.16) { const p1 = along(0.07, yv), p2 = along(0.93, yv); ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke(); }
      if (f.front) {
        for (const [t, col] of [[0.15, PAL.ok], [0.22, PAL.accent]]) {
          const led = along(t, hgt - 0.13); ctx.fillStyle = col; ctx.beginPath(); ctx.arc(led.x, led.y, Math.max(1.6, scale * 0.03), 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = base;
      }
    }
    quad([[x - HALF_W, hgt, z - HALF_W], [x + HALF_W, hgt, z - HALF_W], [x + HALF_W, hgt, z + HALF_W], [x - HALF_W, hgt, z + HALF_W]]);
    ctx.fill(); ctx.fillStyle = 'rgba(127,127,127,.10)'; ctx.fill(); ctx.strokeStyle = PAL.bg; ctx.lineWidth = 1; ctx.stroke();
    const lbl = P(x, hgt + 0.22, z);
    ctx.font = '600 13px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.lineJoin = 'round';
    if (scale > 26) { ctx.strokeStyle = PAL.bg; ctx.lineWidth = 3.5; ctx.strokeText(r.label, lbl.x, lbl.y); ctx.fillStyle = PAL.fg; ctx.fillText(r.label, lbl.x, lbl.y); }
    const all = walls.flatMap(f => f.pts).concat([lbl, P(x, 0, z)]);
    boxes.push({ x0: Math.min(...all.map(p => p.x)), x1: Math.max(...all.map(p => p.x)), y0: Math.min(...all.map(p => p.y)), y1: Math.max(...all.map(p => p.y)), rack: r });
  }
  return boxes;
}

export default function RacksCanvas({ scene }) {
  const stage = useRef(null), canvas = useRef(null), view = useRef({ ...HOME }), boxes = useRef([]), drag = useRef(null);
  const [tip, setTip] = useState('');
  const paint = useCallback(() => {
    const el = canvas.current; if (!el) return;
    const rect = el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    el.width = Math.round(rect.width * dpr); el.height = Math.round(rect.height * dpr);
    const ctx = el.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    boxes.current = draw(ctx, rect.width, rect.height, scene, view.current);
  }, [scene]);
  useEffect(() => {
    paint();
    window.addEventListener('resize', paint);
    return () => window.removeEventListener('resize', paint);
  }, [paint]);
  useEffect(() => {  // preventDefault needs a non-passive listener, which React's onWheel is not
    const el = stage.current;
    const wheel = e => { e.preventDefault(); view.current.zoom = Math.max(0.35, Math.min(4, view.current.zoom * Math.exp(-e.deltaY * 0.0012))); paint(); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [paint]);
  const hit = e => {
    const r = canvas.current.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    return boxes.current.find(b => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1)?.rack;
  };
  return <div className="hangar-wrap">
    <div ref={stage} className="hangar-stage"
      onPointerDown={e => { drag.current = { x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => {
        const d = drag.current;
        if (d) {
          view.current.yaw += (e.clientX - d.x) * 0.008;
          view.current.pitch = Math.max(0.15, Math.min(1.2, view.current.pitch + (e.clientY - d.y) * 0.005));
          d.moved = d.moved || Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 2;
          d.x = e.clientX; d.y = e.clientY; paint(); return;
        }
        setTip(hit(e)?.tip || '');
      }}
      onPointerUp={e => { const d = drag.current; drag.current = null; const rack = d && !d.moved && hit(e); if (rack) window.location.assign(`/nodes/${encodeURIComponent(rack.serverName)}?from=racks`); }}
      onPointerCancel={() => { drag.current = null; }}>
      <canvas ref={canvas} aria-label={`Isometric hangar: one rack per node, height and colour from ${scene.metric.label}`} role="img" />
      {tip && <div className="hangar-tip">{tip}</div>}
    </div>
    <footer className="hangar-footer">
      <button type="button" onClick={() => { view.current = { ...HOME }; paint(); }}>reset view</button>
      <span className="hangar-key"><span className="hangar-swatch" /> {scene.metric.label}, slow to fast</span>
      <span>drag to orbit, wheel to zoom, click a rack to open it</span>
    </footer>
  </div>;
}
