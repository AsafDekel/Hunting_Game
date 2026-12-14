// Debug overlay: open the game with ?debug=1 (works on the live site; shows no private data).
// Other modules report through set() / warn() / tick() / shape(); all are no-ops when the overlay is off.
// The "העתק אבחון" button copies a JSON report the owner can paste into the chat.

export const ON = typeof location !== "undefined" && new URLSearchParams(location.search).has("debug");

const values = new Map();
const warnings = [];
const timers = new Map(); // name → { times: [], durations: [] }
let shapes = [];          // [{ kind: "rect"|"poly"|"dot", pts|rect, color, label }], cleared every frame
let panel = null, info = {};

export function init(meta) {
  info = { ...meta, ua: navigator.userAgent, dpr: devicePixelRatio, screen: `${screen.width}x${screen.height}` };
  if (!ON) return;
  panel = document.createElement("div");
  panel.id = "debug-panel";
  panel.style.cssText = "position:fixed;left:4px;bottom:4px;z-index:9999;max-width:62vw;max-height:45vh;overflow:auto;" +
    "background:rgba(0,0,0,.72);color:#9f9;font:11px/1.35 ui-monospace,Menlo,monospace;padding:6px 8px;border-radius:8px;direction:ltr;white-space:pre-wrap;pointer-events:auto";
  const btn = document.createElement("button");
  btn.textContent = "העתק אבחון";
  btn.style.cssText = "display:block;margin-top:4px;font-size:12px";
  btn.onclick = async () => {
    const text = JSON.stringify(report(), null, 1);
    try { await navigator.clipboard.writeText(text); btn.textContent = "הועתק ✓"; }
    catch { prompt("העתק את הטקסט:", text); }
    setTimeout(() => { btn.textContent = "העתק אבחון"; }, 1500);
  };
  const body = document.createElement("div");
  panel.append(body, btn);
  panel._body = body;
  document.body.appendChild(panel);
  setInterval(render, 500);
  window.addEventListener("error", e => warn(`error: ${e.message}`));
  window.addEventListener("unhandledrejection", e => warn(`promise: ${e.reason?.message || e.reason}`));
}

export function set(key, value) { if (ON) values.set(key, value); }

export function warn(text) {
  if (!ON) return;
  warnings.push(`${new Date().toISOString().slice(11, 19)} ${String(text).slice(0, 200)}`);
  if (warnings.length > 50) warnings.shift();
}

/** Call once per event (and optionally with how long it took, ms): gives a rate per second and timings. */
export function tick(name, ms) {
  if (!ON) return;
  let t = timers.get(name);
  if (!t) timers.set(name, t = { times: [], durations: [] });
  const now = performance.now();
  t.times.push(now);
  while (t.times.length && now - t.times[0] > 2000) t.times.shift();
  if (ms !== undefined) { t.durations.push(ms); if (t.durations.length > 60) t.durations.shift(); }
}

/** Outline to draw this frame on the 2D game canvas (screen pixels). */
export function shape(s) { if (ON) shapes.push(s); }

export function drawShapes(ctx) {
  if (!ON) return;
  ctx.save();
  ctx.font = "11px ui-monospace, monospace";
  for (const s of shapes) {
    ctx.strokeStyle = ctx.fillStyle = s.color || "#0ff";
    ctx.lineWidth = 2;
    if (s.rect) ctx.strokeRect(s.rect.x, s.rect.y, s.rect.w, s.rect.h);
    if (s.pts && s.pts.length) {
      ctx.beginPath();
      s.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (s.closed !== false) ctx.closePath();
      ctx.stroke();
    }
    if (s.dot) { ctx.beginPath(); ctx.arc(s.dot.x, s.dot.y, 5, 0, Math.PI * 2); ctx.fill(); }
    const at = s.rect || s.dot || (s.pts && s.pts[0]);
    if (s.label && at) ctx.fillText(s.label, at.x + 3, at.y - 4);
  }
  ctx.restore();
  shapes = [];
}

function rates() {
  const out = {};
  for (const [name, t] of timers) {
    const d = [...t.durations].sort((a, b) => a - b);
    out[name] = { perSec: +(t.times.length / 2).toFixed(1) };
    if (d.length) Object.assign(out[name], { medianMs: Math.round(d[d.length >> 1]), worstMs: Math.round(d[d.length - 1]) });
  }
  return out;
}

export function report() {
  return { at: new Date().toISOString(), ...info, rates: rates(), values: Object.fromEntries(values), warnings };
}

function render() {
  if (!panel) return;
  const r = rates();
  const lines = [`v${info.version}  fps ${r.frame?.perSec ?? "-"}  detect ${r.detect?.perSec ?? "-"}/s ${r.detect?.medianMs ?? "-"}ms`];
  for (const [k, v] of values) lines.push(`${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
  if (warnings.length) lines.push("! " + warnings[warnings.length - 1]);
  panel._body.textContent = lines.join("\n");
}
