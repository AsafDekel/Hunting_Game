// Face pipeline:
//   0) Each camera frame is copied ONCE into a canvas; detection and recognition both read
//      that same canvas (on iPhone, reading the <video> twice can give mismatched pixels).
//   1) Human (BlazeFace + FaceMesh) finds faces, 468 landmarks and head pose; FaceRes estimates age.
//   2) A quality gate keeps only faces that are big enough, confident and roughly frontal.
//   3) The face is aligned to the standard 112×112 ArcFace layout using 5 landmarks and embedded
//      with InsightFace "w600k_mbf" (ArcFace, MobileFaceNet) via ONNX Runtime Web.
//   We also measure sharpness and brightness of the aligned face for user guidance.
// Note: InsightFace pretrained models are licensed for non-commercial research use.

import { Human } from "../vendor/human.esm.js";
import { CONFIG } from "./config.js";
import { normalize } from "./signature.js";
import { similarityTransform } from "./align.js";

let human = null;
let arc = null; // background worker running ArcFace
let yolo = null; // background worker running YOLOv8 (people + screens)
let nextId = 1;
const pending = new Map();
const yoloPending = new Map();

/** Starts a model worker; results are routed to `map` by request id. */
async function startWorker(script, model, map, opts = {}) {
  const worker = new Worker(new URL(script, import.meta.url), { type: "module" });
  await new Promise((resolve, reject) => {
    worker.onmessage = e => {
      const m = e.data;
      if (m.type === "ready") { worker.provider = m.provider || "wasm"; resolve(); }
      else if (m.type === "result") { map.get(m.id)?.resolve(m); map.delete(m.id); }
      else if (m.type === "error") {
        if (m.id && map.has(m.id)) { map.get(m.id).reject(new Error(m.error)); map.delete(m.id); }
        else reject(new Error(m.error));
      }
    };
    worker.onerror = e => reject(new Error(e.message || "worker failed"));
    worker.postMessage({
      type: "init",
      tryWebGPU: !!opts.tryWebGPU,
      wasmPaths: new URL("../vendor/ort/", import.meta.url).href,
      modelUrl: new URL(model, import.meta.url).href
    });
  });
  return worker;
}

const humanConfig = {
  modelBasePath: "./models/",
  backend: "webgl",
  warmup: "none",
  cacheSensitivity: 0,
  filter: { enabled: false },
  gesture: { enabled: false },
  body: { enabled: false },
  hand: { enabled: false },
  segmentation: { enabled: false },
  object: { enabled: false },
  face: {
    enabled: true,
    detector: { modelPath: "blazeface.json", rotation: true, maxDetected: 6, skipFrames: 0, skipTime: 0, minConfidence: 0.4, return: false },
    mesh: { enabled: true, modelPath: "facemesh.json" },
    iris: { enabled: false },
    emotion: { enabled: false },
    attention: { enabled: false },
    antispoof: { enabled: true, modelPath: "antispoof.json", skipFrames: 0, skipTime: 0 }, // real face vs. photo/screen
    liveness: { enabled: false },
    description: { enabled: true, modelPath: "faceres.json", skipFrames: 0, skipTime: 0, minConfidence: 0.1 } // age estimate
  }
};

/** Which chip runs person detection: "webgpu" (graphics) or "wasm" (processor). */
export const yoloProvider = () => yolo?.provider || null;

/** opts.safeMode: after a crash, everything on the processor (the graphics path needs more memory). */
export async function loadModels(onProgress, opts = {}) {
  onProgress?.("מודל איתור פנים");
  human = new Human(humanConfig);
  await human.load();
  onProgress?.("מודל איתור אנשים (YOLO)");
  yolo = await startWorker("./yolo-worker.js", "../models/yolov8n-seg.onnx", yoloPending, { tryWebGPU: CONFIG.yoloTryWebGPU && !opts.safeMode });
  onProgress?.("מודל זיהוי פנים (ArcFace)");
  arc = await startWorker("./arc-worker.js", "../models/w600k_mbf.onnx", pending);
}

// ---------------------------------------------------------------- frame grab

const frameCanvas = document.createElement("canvas");
const frameCtx = frameCanvas.getContext("2d", { willReadFrequently: false });

function grabFrame(video) {
  const w = video.videoWidth, h = video.videoHeight;
  const scale = Math.min(1, 1920 / Math.max(w, h));
  const cw = Math.round(w * scale), ch = Math.round(h * scale);
  if (frameCanvas.width !== cw || frameCanvas.height !== ch) { frameCanvas.width = cw; frameCanvas.height = ch; }
  frameCtx.drawImage(video, 0, 0, cw, ch);
  return { canvas: frameCanvas, scale };
}

// ---------------------------------------------------------------- alignment + embedding

const ARC_TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const avgPts = (mesh, ids) => {
  let x = 0, y = 0;
  for (const i of ids) { x += mesh[i][0]; y += mesh[i][1]; }
  return [x / ids.length, y / ids.length];
};
function fivePoints(mesh) {
  // Order by position in the image (left eye, right eye, nose, left/right mouth corner).
  const eyes = [avgPts(mesh, [33, 133]), avgPts(mesh, [362, 263])].sort((a, b) => a[0] - b[0]);
  const mouth = [[mesh[61][0], mesh[61][1]], [mesh[291][0], mesh[291][1]]].sort((a, b) => a[0] - b[0]);
  return [eyes[0], eyes[1], [mesh[4][0], mesh[4][1]], mouth[0], mouth[1]];
}

/** 2D head pose from landmarks in image coordinates: nose offset from the eye midpoint, in eye-distance units. */
function pose2d(mesh) {
  const [le, re, nose] = fivePoints(mesh);
  const mid = [(le[0] + re[0]) / 2, (le[1] + re[1]) / 2];
  const ipd = Math.hypot(re[0] - le[0], re[1] - le[1]) || 1;
  return { x: (nose[0] - mid[0]) / ipd, y: (nose[1] - mid[1]) / ipd, ipdPx: ipd };
}

const alignCanvas = document.createElement("canvas");
alignCanvas.width = alignCanvas.height = 112;
const alignCtx = alignCanvas.getContext("2d", { willReadFrequently: true });
let lastCrop = null;

/** Sharpness (variance of the Laplacian) and mean brightness of the central face area. */
function cropStats(d) {
  const g = new Float32Array(112 * 112);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let sum = 0, sum2 = 0, n = 0, bright = 0, bn = 0;
  for (let y = 24; y < 100; y++) {
    for (let x = 20; x < 92; x++) {
      const i = y * 112 + x;
      const lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - 112] - g[i + 112];
      sum += lap; sum2 += lap * lap; n++;
      bright += g[i]; bn++;
    }
  }
  const mean = sum / n;
  return { sharpness: sum2 / n - mean * mean, brightness: bright / bn };
}

async function embed(source, mesh) {
  const m = similarityTransform(fivePoints(mesh), ARC_TEMPLATE);
  alignCtx.setTransform(1, 0, 0, 1, 0, 0);
  alignCtx.fillStyle = "#000";
  alignCtx.fillRect(0, 0, 112, 112);
  alignCtx.setTransform(...m);
  alignCtx.drawImage(source, 0, 0);
  alignCtx.setTransform(1, 0, 0, 1, 0, 0);
  const img = alignCtx.getImageData(0, 0, 112, 112);
  lastCrop = img;
  const d = img.data;
  const N = 112 * 112;
  const t = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    t[i] = (d[i * 4] - 127.5) / 127.5;
    t[N + i] = (d[i * 4 + 1] - 127.5) / 127.5;
    t[2 * N + i] = (d[i * 4 + 2] - 127.5) / 127.5;
  }
  const stats = cropStats(d);
  const id = nextId++;
  const res = await new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    arc.postMessage({ type: "run", id, data: t }, [t.buffer]);
  });
  return { embedding: normalize(res.embedding), ...stats };
}

/** Draws the last aligned face (what the recognizer actually sees) into a canvas. */
export function drawLastCrop(canvas) {
  if (!lastCrop || !canvas) return;
  canvas.width = canvas.height = 112;
  canvas.getContext("2d").putImageData(lastCrop, 0, 0);
}

// ---------------------------------------------------------------- people + screens (YOLO)

const YOLO_SIZE = 640;
const yoloCanvas = document.createElement("canvas");
yoloCanvas.width = yoloCanvas.height = YOLO_SIZE;
const yoloCtx = yoloCanvas.getContext("2d", { willReadFrequently: true });

/** Detects people and screens in `source` (canvas). Returns boxes in source pixels. */
async function detectObjects(source) {
  const w = source.width, h = source.height;
  const r = YOLO_SIZE / Math.max(w, h);
  yoloCtx.fillStyle = "#727272";
  yoloCtx.fillRect(0, 0, YOLO_SIZE, YOLO_SIZE);
  yoloCtx.drawImage(source, 0, 0, Math.round(w * r), Math.round(h * r));
  const rgba = yoloCtx.getImageData(0, 0, YOLO_SIZE, YOLO_SIZE).data;
  const id = nextId++;
  const res = await new Promise((resolve, reject) => {
    yoloPending.set(id, { resolve, reject });
    yolo.postMessage({ type: "run", id, rgba, minScore: Math.min(CONFIG.personMinScore, CONFIG.screenMinScore), maskMinScore: CONFIG.furnitureMinScore }, [rgba.buffer]);
  });
  return res.detections.map(d => ({
    label: d.label, score: d.score, box: { x: d.x / r, y: d.y / r, w: d.w / r, h: d.h / r },
    mask: d.mask ? { box: { x: d.mask.x / r, y: d.mask.y / r, w: d.mask.w / r, h: d.mask.h / r }, gw: d.mask.gw, gh: d.mask.gh, data: d.mask.data } : null
  }));
}

// ---------------------------------------------------------------- detection

const DEG = 180 / Math.PI;

function quality(f, sizePx, lim) {
  const a = f.rotation?.angle || {};
  const yaw = (a.yaw || 0) * DEG, pitch = (a.pitch || 0) * DEG, roll = (a.roll || 0) * DEG;
  let reason = "";
  if (!f.mesh || f.mesh.length < 300) reason = "no-mesh";
  else if (sizePx < CONFIG.minFacePx) reason = "small";
  else if ((f.boxScore ?? f.score) < CONFIG.minDetScore || (f.faceScore ?? f.score) < CONFIG.minDetScore) reason = "unsure";
  else if (Math.abs(yaw) > lim.maxYawDeg || Math.abs(pitch) > lim.maxPitchDeg) reason = "angle";
  return { ok: !reason, reason, yaw, pitch, roll };
}

/**
 * Returns faces sorted by size:
 * [{box:{x,y,w,h} (video pixels), age, quality, pose:{x,y,ipdPx}, embedding|null, sharpness, brightness}]
 * Embeddings are computed only for faces that pass the quality gate (biggest first).
 */
export async function detectFaces(source, opts = {}) {
  return (await detectScene(source, { ...opts, objects: false })).faces;
}

const SCREEN_LABELS = new Set(["tv", "laptop", "cell phone"]);
const FURNITURE_LABELS = new Set(["chair", "couch", "potted plant", "bed", "dining table"]);

/**
 * Faces plus (optionally) people and screens in one pass:
 * { faces: [...as above], persons: [{box, score}], screens: [{box, label}] } — all in video pixels.
 */
export async function detectScene(source, { maxEmbed = CONFIG.maxEmbedPerFrame, maxYawDeg = CONFIG.maxYawDeg, maxPitchDeg = CONFIG.maxPitchDeg, age = true, objects = true } = {}) {
  if (!human || !arc) return { faces: [], persons: [], screens: [], furniture: [] };
  let scale = 1;
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || !source.videoWidth) return { faces: [], persons: [], screens: [], furniture: [] };
    const g = grabFrame(source);
    source = g.canvas;
    scale = g.scale;
  }
  // Age (FaceRes) is optional per call: the game asks for it only every few frames to save time.
  // Faces (Human, on the GPU) and people/screens (YOLO, background thread) run in parallel.
  const objectsP = objects && yolo ? detectObjects(source) : Promise.resolve([]);
  const res = await human.detect(source, { face: { description: { enabled: age } } });
  const lim = { maxYawDeg, maxPitchDeg };
  const faces = (res.face || [])
    .map(f => {
      const [x, y, w, h] = f.box;
      const p = f.mesh && f.mesh.length > 300 ? pose2d(f.mesh) : { x: 0, y: 0, ipdPx: 0 };
      return {
        raw: f,
        box: { x: x / scale, y: y / scale, w: w / scale, h: h / scale },
        age: f.age ?? null,
        real: typeof f.real === "number" ? f.real : null,
        quality: quality(f, w / scale, lim),
        pose: { x: p.x, y: p.y, ipdPx: p.ipdPx / scale },
        embedding: null, sharpness: null, brightness: null
      };
    })
    .sort((a, b) => b.box.w - a.box.w);
  let n = 0;
  for (const f of faces) {
    if (!f.quality.ok || n >= maxEmbed) continue;
    Object.assign(f, await embed(source, f.raw.mesh));
    n++;
  }
  for (const f of faces) delete f.raw;
  const sc = b => ({ x: b.x / scale, y: b.y / scale, w: b.w / scale, h: b.h / scale });
  const objs = (await objectsP).map(o => ({ ...o, box: sc(o.box), mask: o.mask ? { ...o.mask, box: sc(o.mask.box) } : null }));
  return {
    faces,
    persons: objs.filter(o => o.label === "person" && o.score >= CONFIG.personMinScore).map(o => ({ box: o.box, score: o.score, mask: o.mask })),
    screens: objs.filter(o => SCREEN_LABELS.has(o.label) && o.score >= CONFIG.screenMinScore).map(o => ({ box: o.box, label: o.label, score: o.score })),
    furniture: objs.filter(o => FURNITURE_LABELS.has(o.label) && o.score >= CONFIG.furnitureMinScore).map(o => ({ box: o.box, label: o.label, score: o.score, mask: o.mask }))
  };
}

/** facing: "user" (front) or "environment" (back). Higher resolution = sharper faces at distance. */
export async function startCamera(video, facing) {
  stopCamera(video);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } }
  });
  video.srcObject = stream;
  await video.play();
}

export function stopCamera(video) {
  const stream = video?.srcObject;
  if (stream) stream.getTracks().forEach(t => t.stop());
  if (video) video.srcObject = null;
}
