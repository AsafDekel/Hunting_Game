// People and screen detection (YOLOv8n, COCO) in a background thread.
// Input: a 640×640 letterboxed RGBA frame. Output: boxes in that 640×640 space.
// Note: YOLOv8 (Ultralytics) is AGPL-3.0 licensed — fine for a prototype, check before publishing.
import * as ort from "../vendor/ort/ort.wasm.min.mjs";

const SIZE = 640;
const KEEP = { 0: "person", 62: "tv", 63: "laptop", 67: "cell phone", 56: "chair", 57: "couch", 58: "potted plant", 59: "bed", 60: "dining table" };
const CLASSES = Object.keys(KEEP).map(Number);
let session = null;

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

function postprocess(out, minScore) {
  // out: [1, 84, 8400] → rows 0..3 = cx, cy, w, h; rows 4..83 = class scores
  const n = out.length / 84;
  const found = [];
  for (let i = 0; i < n; i++) {
    let best = 0, cls = -1;
    for (const c of CLASSES) {
      const s = out[(4 + c) * n + i];
      if (s > best) { best = s; cls = c; }
    }
    if (best < minScore) continue;
    const cx = out[i], cy = out[n + i], w = out[2 * n + i], h = out[3 * n + i];
    found.push({ label: KEEP[cls], score: best, x: cx - w / 2, y: cy - h / 2, w, h });
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const d of found) if (!kept.some(k => k.label === d.label && iou(k, d) > 0.45)) kept.push(d);
  return kept.slice(0, 20);
}

self.onmessage = async e => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      ort.env.wasm.wasmPaths = msg.wasmPaths;
      ort.env.wasm.numThreads = 1;
      session = await ort.InferenceSession.create(msg.modelUrl, { executionProviders: ["wasm"] });
      self.postMessage({ type: "ready" });
    } else if (msg.type === "run") {
      const rgba = msg.rgba, N = SIZE * SIZE;
      const t = new Float32Array(3 * N);
      for (let i = 0; i < N; i++) {
        t[i] = rgba[i * 4] / 255;
        t[N + i] = rgba[i * 4 + 1] / 255;
        t[2 * N + i] = rgba[i * 4 + 2] / 255;
      }
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, SIZE, SIZE]) });
      self.postMessage({ type: "result", id: msg.id, detections: postprocess(out[session.outputNames[0]].data, msg.minScore) });
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, error: String((err && err.message) || err) });
  }
};
