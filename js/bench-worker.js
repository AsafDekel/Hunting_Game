// Measures how fast a model runs on this device (used by probe.html only).
// msg: { model, input: [n,c,h,w], provider: "wasm"|"webgpu", runs }
self.onmessage = async e => {
  const { model, input, provider, runs } = e.data;
  try {
    const ort = provider === "webgpu"
      ? await import("../vendor/ort/ort.webgpu.min.mjs")
      : await import("../vendor/ort/ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
    ort.env.wasm.numThreads = 1; // GitHub Pages is not cross-origin isolated: no threads
    const t0 = performance.now();
    const session = await ort.InferenceSession.create(new URL(model, import.meta.url).href, { executionProviders: [provider] });
    const loadMs = performance.now() - t0;
    const size = input.reduce((a, b) => a * b, 1);
    const data = new Float32Array(size);
    for (let i = 0; i < size; i++) data[i] = Math.random();
    const feeds = { [session.inputNames[0]]: new ort.Tensor("float32", data, input) };
    const times = [];
    for (let i = 0; i < runs; i++) {
      const t = performance.now();
      await session.run(feeds);
      times.push(performance.now() - t);
    }
    const first = times[0];
    const rest = times.slice(1).sort((a, b) => a - b);
    self.postMessage({ ok: true, loadMs: Math.round(loadMs), firstMs: Math.round(first),
      medianMs: Math.round(rest[rest.length >> 1] ?? first), worstMs: Math.round(rest[rest.length - 1] ?? first) });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.message || err).slice(0, 300) });
  }
};
