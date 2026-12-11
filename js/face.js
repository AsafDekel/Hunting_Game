// Face pipeline:
//   1) Human (BlazeFace + FaceMesh) finds faces, 468 landmarks and head pose; FaceRes estimates age.
//   2) A quality gate keeps only faces that are big enough, confident and roughly frontal.
//   3) The face is aligned to the standard 112×112 ArcFace layout using 5 landmarks
//      (eyes, nose tip, mouth corners) and embedded with InsightFace "w600k_mbf" (ArcFace,
//      MobileFaceNet backbone) via ONNX Runtime Web.
// Note: InsightFace pretrained models are licensed for non-commercial research use.

import { Human } from "../vendor/human.esm.js";
import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { CONFIG } from "./config.js";
import { normalize } from "./signature.js";
import { similarityTransform } from "./align.js";

let human = null;
let arc = null;

const humanConfig = {
  modelBasePath: "./models/",
  backend: "webgl",
  warmup: "none",
  cacheSensitivity: 0,
  filter: { enabled: false },
  gesture: { enabled: false },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  segmentation: { enabled: false },
  face: {
    enabled: true,
    detector: { modelPath: "blazeface.json", rotation: true, maxDetected: 6, skipFrames: 0, skipTime: 0, minConfidence: 0.4, return: false },
    mesh: { enabled: true, modelPath: "facemesh.json" },
    iris: { enabled: false },
    emotion: { enabled: false },
    attention: { enabled: false },
    antispoof: { enabled: false },
    liveness: { enabled: false },
    description: { enabled: true, modelPath: "faceres.json", skipFrames: 0, skipTime: 0, minConfidence: 0.1 } // age estimate
  }
};

export async function loadModels(onProgress) {
  onProgress?.("מודל איתור פנים");
  human = new Human(humanConfig);
  await human.load();
  onProgress?.("מודל זיהוי פנים (ArcFace)");
  ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
  ort.env.wasm.numThreads = 1; // GitHub Pages can't enable multi-threading
  arc = await ort.InferenceSession.create(new URL("../models/w600k_mbf.onnx", import.meta.url).href, { executionProviders: ["wasm"] });
}

// ---------------------------------------------------------------- alignment

const ARC_TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const avgPts = (mesh, ids) => {
  let x = 0, y = 0;
  for (const i of ids) { x += mesh[i][0]; y += mesh[i][1]; }
  return [x / ids.length, y / ids.length];
};
function fivePoints(mesh) {
  // image-left eye, image-right eye, nose tip, mouth corners (camera image is not mirrored)
  return [avgPts(mesh, [33, 133]), avgPts(mesh, [362, 263]), [mesh[4][0], mesh[4][1]], [mesh[61][0], mesh[61][1]], [mesh[291][0], mesh[291][1]]];
}

const alignCanvas = typeof OffscreenCanvas !== "undefined"
  ? new OffscreenCanvas(112, 112)
  : Object.assign(document.createElement("canvas"), { width: 112, height: 112 });
const alignCtx = alignCanvas.getContext("2d", { willReadFrequently: true });

async function embed(source, mesh) {
  const m = similarityTransform(fivePoints(mesh), ARC_TEMPLATE);
  alignCtx.setTransform(1, 0, 0, 1, 0, 0);
  alignCtx.fillStyle = "#000";
  alignCtx.fillRect(0, 0, 112, 112);
  alignCtx.setTransform(...m);
  alignCtx.drawImage(source, 0, 0);
  alignCtx.setTransform(1, 0, 0, 1, 0, 0);
  const d = alignCtx.getImageData(0, 0, 112, 112).data;
  const N = 112 * 112;
  const t = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    t[i] = (d[i * 4] - 127.5) / 127.5;
    t[N + i] = (d[i * 4 + 1] - 127.5) / 127.5;
    t[2 * N + i] = (d[i * 4 + 2] - 127.5) / 127.5;
  }
  const out = await arc.run({ [arc.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, 112, 112]) });
  return normalize(out[arc.outputNames[0]].data);
}

// ---------------------------------------------------------------- detection

const DEG = 180 / Math.PI;

function quality(f, sizePx) {
  const a = f.rotation?.angle || {};
  const yaw = (a.yaw || 0) * DEG, pitch = (a.pitch || 0) * DEG, roll = (a.roll || 0) * DEG;
  let reason = "";
  if (!f.mesh || f.mesh.length < 300) reason = "no-mesh";
  else if (sizePx < CONFIG.minFacePx) reason = "small";
  else if ((f.boxScore ?? f.score) < CONFIG.minDetScore || (f.faceScore ?? f.score) < CONFIG.minDetScore) reason = "unsure";
  else if (Math.abs(yaw) > CONFIG.maxYawDeg || Math.abs(pitch) > CONFIG.maxPitchDeg) reason = "angle";
  return { ok: !reason, reason, yaw, pitch, roll };
}

/**
 * Returns faces sorted by size: [{box:{x,y,w,h}, age, quality:{ok, reason, yaw, pitch, roll}, embedding|null}].
 * Embeddings are computed only for faces that pass the quality gate (biggest first).
 */
export async function detectFaces(source, { embedAll = true, maxEmbed = CONFIG.maxEmbedPerFrame } = {}) {
  if (!human || !arc) return [];
  if (source instanceof HTMLVideoElement && (source.readyState < 2 || !source.videoWidth)) return [];
  const res = await human.detect(source);
  const faces = (res.face || [])
    .map(f => {
      const [x, y, w, h] = f.box;
      return { raw: f, box: { x, y, w, h }, age: f.age ?? null, quality: quality(f, w), embedding: null };
    })
    .sort((a, b) => b.box.w - a.box.w);
  let n = 0;
  for (const f of faces) {
    if (!embedAll || !f.quality.ok || n >= maxEmbed) continue;
    f.embedding = await embed(source, f.raw.mesh);
    n++;
  }
  for (const f of faces) delete f.raw;
  return faces;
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
