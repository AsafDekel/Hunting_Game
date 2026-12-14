# WP0 — Foundations

**Goal:** make the repo safe for an agent to change without seeing the phone: tests that run from
the repo, a way to measure the owner's iPhone, a debug overlay, and removal of dead weight.
No gameplay change. One release ("version 12: מאחורי הקלעים").

**Depends on:** nothing. **Everything else depends on this.**

## Already in the repo (starting material)

- `tools/test/firebase-stub.js` — localStorage-backed replacement for `vendor/firebase.bundle.js`.
- `tools/test/seed.html` — creates a registered test player in the stub so a test can go straight to the home screen.
- `tools/test/e2e/smoke.py` — a working example: static server, stub via request routing, fake camera,
  fake gyro, starts a game, checks the health bar, saves a screenshot.
- `tools/test/README.md` — how to run.

## Tasks

### 0.1 Test hooks in the app (small, guarded)

In `js/config.js`, after `CONFIG` is defined:

```js
export const TEST_MODE = ["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("test");
if (TEST_MODE) {
  try { deepMerge(CONFIG, JSON.parse(localStorage.getItem("facetag:configOverride") || "{}")); } catch {}
}
```

`deepMerge` merges plain objects key by key and replaces arrays. In `js/app.js`, when `TEST_MODE`:
`window.__ft = { game, world, state, config: CONFIG, resolveShot, targetUnderCrosshair, computeScores }`
and add `__ft.injectScene = fn` — when set, `detectLoop` calls `fn()` instead of `detectScene(...)`.
This lets tests feed exact detections (boxes, masks) without running models.

`config.js` is also imported by workers; `location` exists there, `localStorage` does not — keep the
override read inside a `typeof localStorage !== "undefined"` check.

### 0.2 Unit tests for what is already pure

Create `tools/test/unit/` with `node --test` files (shim `localStorage` and `crypto.subtle` where needed):

| Module | Cases |
|---|---|
| `js/account.js` | `normalizePhone`: `050-123-4567` and `+972 50 1234567` → `972501234567`; `123` → `null`. `playerIdForPhone` is stable and starts with `p_` |
| `js/monsters.js` `MonsterBank` | first run has 1; kill → 0 and next in `monsterGrantMs`; steps shorten the wait; never above `monsterMax`; survives reload |
| `js/signature.js` | encode/decode round trip keeps cosine ≥ 0.99; `simTo` uses the top-3 mean |
| `js/tracker.js` `decideIdentity` | clear match → player; below threshold but within `uncertainBand` → unknown; self candidate → `self` |
| scores | move the body of `computeScores` (in `app.js`) into `js/game/scores.js` as `scoreTable(hits, players, config)`; test theft never below 0, loot claimed once, legacy ids mapped through `migratedTo` |

Add `.github/workflows/test.yml`: on push and pull request, Node 20, `node --test tools/test/unit/*.test.mjs`.

### 0.3 Synthetic test room

`tools/test/media/make-room.html`: a three.js page that renders a simple room (floor, two walls, a
box "sofa" 2.0×0.9×0.85 m at 2.5 m, a "table" 1.2×0.8×0.75 m on four legs at 2 m to the right, a
low wide "bed" 1.6×2.0×0.5 m) from a camera at height 1.4 m, pitch −10°, vertical fov 68°, 720×1280.
It writes `room.png`, `room-depth.json` (true z-depth in meters on a 90×160 grid) and
`room-masks.json` (boxes + 160-grid masks per object, labelled couch / dining table / bed), produced
by rendering each object alone. A script turns `room.png` into `room.y4m` (see `04-engineering.md`).
These files are committed. They are the ground truth for WP1 and WP2 tests.

### 0.4 `probe.html` — what can this phone do?

A standalone page (no login). One big "התחל בדיקה" button (permissions need a tap). It measures and
prints a JSON block with a "העתק" button:

- user agent, screen size, `devicePixelRatio`, camera resolution actually delivered for the game's constraints;
- `DeviceOrientationEvent` / `DeviceMotionEvent` permission results and event rates;
- `navigator.gpu` present? adapter obtained? `navigator.xr?.isSessionSupported("immersive-ar")` result;
- onnxruntime-web: for each model present in `models/` (ArcFace, YOLOv8n-seg, and the depth model if
  the file exists), for each available execution provider (`wasm`, and `webgpu` if the WebGPU build is
  vendored): load time, then median and worst of 10 runs on a camera frame, in a worker;
- three.js: frames per second of the current world with 3 monsters for 5 s, at pixel ratio 2 and 3.

The owner opens `…/Hunting_Game/probe.html` on his iPhone and pastes the JSON. Store the pasted
result in `docs/device-reports/<date>-<device>.json`. WP2 tier B and WP4 tier 2 read their go/no-go from it.

### 0.5 Debug overlay — `js/debug.js`

Active with `?debug=1` (works on the live site; shows no private data). Contents and the diagnostics
JSON are specified in `04-engineering.md` §5. Other modules report through one function,
`debug.set(key, value)` / `debug.warn(text)`, which is a no-op when the overlay is off.
Draw outlines on `#game-canvas`: person boxes, anchors, and later mattes and spots.

### 0.6 Clean-up (verify each with `grep -rn` before deleting)

- `js/world.js` (old 2D world, not imported).
- `vendor/face-api.esm.js` and `models/tiny_face_detector_model*`, `models/face_landmark_68_model*`,
  `models/face_recognition_model*` (face-api is no longer used).
- `models/yolov8n.onnx` (replaced by `yolov8n-seg.onnx`).
- Fix the two garbled comment lines in `js/config.js` (comments that ended up after the wrong key
  around `ignoreZoneDeg`, `personMaskMaxAgeMs`, `monsterMinDist`).
- Update the file list at the bottom of `README.md`.
- Create `vendor/README.md`: each library, version, licence, where it came from.
- Bump `CACHE` in `sw.js`.

### 0.7 Version in one place

Add `export const VERSION = 12;` to `js/config.js`; `app.js` writes the label
(`FaceTag · גרסה ${VERSION}`) into the home screen at boot instead of the hard-coded text in
`index.html`. `sw.js` keeps its own `CACHE` string (it cannot import the module cheaply); the release
checklist in `CLAUDE.md` still applies.

## Acceptance

- [ ] `node --test tools/test/unit/*.test.mjs` passes locally and in the GitHub Action.
- [ ] `python3 tools/test/e2e/smoke.py` passes from a fresh clone (after installing Playwright) and its screenshot shows the game screen.
- [ ] A test using `__ft.injectScene` with `room-masks.json` creates anchors in `world.anchors` with the right labels.
- [ ] `?test=1` on a non-local host does nothing (unit-test the guard function with a fake `location`).
- [ ] `probe.html` produces JSON in desktop Chrome; the WebGPU and XR fields are filled (true/false, not missing).
- [ ] `?debug=1` shows the overlay in simulation; the copy button yields valid JSON.
- [ ] The game still plays in simulation exactly as version 11 (smoke test + a monster kill through `__ft.resolveShot`).
- [ ] Repo size dropped by the deleted model files; live site loads with a clean cache (new `CACHE` name).

## Owner actions after release

1. Open the site, confirm "גרסה 12", play one minute.
2. Open `probe.html` on the iPhone, tap the button, paste the result in chat.

## Out of scope

Splitting `app.js` beyond `scores.js`. Any gameplay or visual change.
