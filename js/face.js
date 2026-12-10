import * as faceapi from "../vendor/face-api.esm.js";
import { CONFIG } from "./config.js";

let options = null;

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
  options = new faceapi.TinyFaceDetectorOptions({ inputSize: CONFIG.detectorInputSize, scoreThreshold: 0.5 });
}

/** Returns [{box: {x, y, w, h} in video pixels, descriptor: number[128]}]. */
export async function detectFaces(video) {
  if (!options || !video || video.readyState < 2 || !video.videoWidth) return [];
  const results = await faceapi.detectAllFaces(video, options).withFaceLandmarks().withFaceDescriptors();
  return results.map(r => ({
    box: { x: r.detection.box.x, y: r.detection.box.y, w: r.detection.box.width, h: r.detection.box.height },
    descriptor: Array.from(r.descriptor)
  }));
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
