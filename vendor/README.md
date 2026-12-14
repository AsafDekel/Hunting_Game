# Vendored libraries

| Path | Library | Version | Licence | Source |
|---|---|---|---|---|
| `firebase.bundle.js` | Firebase JS SDK (app, auth, firestore), bundled with esbuild | 11.x | Apache-2.0 | npm `firebase` |
| `human.esm.js` | @vladmandic/human (face detection, mesh, age, antispoof) | 3.3.6 | MIT | npm `@vladmandic/human` |
| `three.bundle.js` | three.js + RoomEnvironment | r170 | MIT | npm `three` |
| `ort/ort.wasm.min.mjs`, `ort-wasm-simd-threaded.*` | onnxruntime-web, WASM build | 1.20.1 | MIT | npm `onnxruntime-web` |
| `ort/ort.webgpu.min.mjs`, `ort-wasm-simd-threaded.jsep.*` | onnxruntime-web, WebGPU build (loaded only where WebGPU is used) | 1.20.1 | MIT | npm `onnxruntime-web` |
| `mphands/` | MediaPipe Hands (finger-gun aiming) — to be removed by WP3 | 0.4.1675469240 | Apache-2.0 | npm `@mediapipe/hands` |

Models (`models/`): Human models (MIT); `w600k_mbf.onnx` InsightFace ArcFace (**non-commercial only**);
`yolov8n-seg.onnx` Ultralytics YOLOv8 (**AGPL-3.0**); `depth_anything_v2_vits_q8.onnx` Depth Anything V2 Small (Apache-2.0), made as described in `tools/models/README.md`.
