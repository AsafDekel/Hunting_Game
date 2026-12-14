// Runs the ArcFace model in a background thread so the game screen never freezes.
import * as ort from "../vendor/ort/ort.wasm.min.mjs";

let session = null;

self.onmessage = async e => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      ort.env.wasm.wasmPaths = msg.wasmPaths;
      ort.env.wasm.numThreads = 1;
      session = await ort.InferenceSession.create(msg.modelUrl, { executionProviders: ["wasm"], enableCpuMemArena: false, enableMemPattern: false } /* lower peak memory: iPhone kills heavy tabs */);
      self.postMessage({ type: "ready" });
    } else if (msg.type === "run") {
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", msg.data, [1, 3, 112, 112]) });
      const emb = out[session.outputNames[0]].data;
      self.postMessage({ type: "result", id: msg.id, embedding: emb }, [emb.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, error: String(err && err.message || err) });
  }
};
