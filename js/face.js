import * as faceapi from "../vendor/face-api.esm.js";

let ready = false;
const optionsCache = new Map();

function detectorOptions(inputSize) {
  if (!optionsCache.has(inputSize)) {
    optionsCache.set(inputSize, new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold: 0.45 }));
  }
  return optionsCache.get(inputSize);
}

/** Loads the three models (about 7 MB, cached by the browser after the first time). */
export async function loadModels(onProgress) {
  try { await faceapi.tf.setBackend("webgl"); } catch { /* falls back automatically */ }
  await faceapi.tf.ready();
  const url = "./models";
  onProgress?.("גלאי פנים");
  await faceapi.nets.tinyFaceDetector.loadFromUri(url);
  onProgress?.("מפת פנים");
  await faceapi.nets.faceLandmark68Net.loadFromUri(url);
  onProgress?.("מודל זיהוי פנים");
  await faceapi.nets.faceRecognitionNet.loadFromUri(url);
  ready = true;
}

/** Head pose from the 68 landmarks, relative to the distance between the eyes.
 *  yaw: left/right turn (≈0 when looking straight), pitch: chin up (smaller) / down (bigger). */
function poseFrom(pts) {
  const avg = (a, b) => {
    let x = 0, y = 0;
    for (let i = a; i <= b; i++) { x += pts[i].x; y += pts[i].y; }
    const n = b - a + 1;
    return { x: x / n, y: y / n };
  };
  const le = avg(36, 41), re = avg(42, 47), nose = pts[30];
  const mid = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const eyeDist = Math.hypot(re.x - le.x, re.y - le.y) || 1;
  return { yaw: (nose.x - mid.x) / eyeDist, pitch: (nose.y - mid.y) / eyeDist };
}

/** Returns [{box: {x, y, w, h} in video pixels, descriptor: number[128], pose: {yaw, pitch}}]. */
export async function detectFaces(video, inputSize = 320) {
  if (!ready || !video || video.readyState < 2 || !video.videoWidth) return [];
  const results = await faceapi
    .detectAllFaces(video, detectorOptions(inputSize))
    .withFaceLandmarks()
    .withFaceDescriptors();
  return results.map(r => {
    const b = r.detection.box;
    return {
      box: { x: b.x, y: b.y, w: b.width, h: b.height },
      descriptor: Array.from(r.descriptor),
      pose: poseFrom(r.landmarks.positions)
    };
  });
}

/** facing: "user" (front) or "environment" (back). */
export async function startCamera(video, facing) {
  stopCamera(video);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }
  });
  video.srcObject = stream;
  await video.play();
}

export function stopCamera(video) {
  const stream = video?.srcObject;
  if (stream) stream.getTracks().forEach(t => t.stop());
  if (video) video.srcObject = null;
}
