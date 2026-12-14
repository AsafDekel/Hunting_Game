// Depth from one camera frame (Depth Anything V2 Small, 8-bit, input 252×448) in a background thread.
// Output: relative inverse depth per pixel (bigger = nearer); js/scene/depth-fit.js turns it into meters.
// WASM by default (on the owner's iPhone it was faster than WebGPU and uses less memory); WebGPU only if asked.
let session = null, ort = null, provider = "wasm";
const W = 252, H = 448;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

async function create(name, modelUrl, wasmPaths) {
  const mod = name === "webgpu" ? await import("../vendor/ort/ort.webgpu.min.mjs") : await import("../vendor/ort/ort.wasm.min.mjs");
  mod.env.wasm.wasmPaths = wasmPaths;
  mod.env.wasm.numThreads = 1;
  const s = await mod.InferenceSession.create(modelUrl, { executionProviders: [name], enableCpuMemArena: false, enableMemPattern: false } /* lower peak memory */);
  // one real run: a WebGPU adapter that exists can still fail on first use
  await s.run({ [s.inputNames[0]]: new mod.Tensor("float32", new Float32Array(3 * W * H), [1, 3, H, W]) });
  return { mod, s };
}

self.onmessage = async e => {
  const msg = e.data;
  if (msg.type === "init") {
    for (const name of msg.tryWebGPU && self.navigator?.gpu ? ["webgpu", "wasm"] : ["wasm"]) {
      try {
        const r = await create(name, msg.modelUrl, msg.wasmPaths);
        ort = r.mod; session = r.s; provider = name;
        self.postMessage({ type: "ready", provider });
        return;
      } catch (err) { /* try the next one */ }
    }
    self.postMessage({ type: "error", error: "depth model could not start" });
    return;
  }
  if (msg.type === "run") {
    try {
      const px = msg.rgba, t = new Float32Array(3 * W * H);
      for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) t[c * W * H + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
      const t0 = performance.now();
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, H, W]) });
      const depth = new Float32Array(out[session.outputNames[0]].data);
      self.postMessage({ type: "result", id: msg.id, depth, w: W, h: H, ms: performance.now() - t0, provider }, [depth.buffer]);
    } catch (err) {
      self.postMessage({ type: "error", id: msg.id, error: String(err?.message || err) });
    }
  }
};
