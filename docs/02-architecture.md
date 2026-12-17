# 2. Architecture

## 1. What exists today (version 11)

Static site. No server code. `index.html` loads `js/app.js` as an ES module.

```
index.html, style.css, manifest.json, sw.js      screens, styles, PWA, model cache
js/config.js        Firebase web config + CONFIG (every tuning number)
js/app.js           1,900 lines: boot, login, face capture, home, scores, the whole game screen
js/firebase.js      all Firestore/Auth calls (players, hits, loot)
js/account.js       phone number → player id (SHA-256)
js/face.js          camera, Human (face detect/mesh/age/antispoof), starts the two workers, detectScene()
js/arc-worker.js    ArcFace embeddings (onnxruntime-web, WASM) in a Web Worker
js/yolo-worker.js   YOLOv8n-seg: persons, screens, furniture + silhouette masks, in a Web Worker
js/align.js         5-point face alignment
js/signature.js     face signature: samples, similarity, encode/decode
js/tracker.js       PersonTracker: who is a player / NPC / self, sticky identity per track
js/world3d.js       1,400 lines: three.js world, gyro camera, monsters (no props since v19), orbs, loot
js/viewgun.js       first-person pistol on its own canvas
js/bullets.js       2D bullet and impact effects
js/effects.js       2D splatter and floating text
js/sound.js         Web Audio sounds and speech
js/monsters.js      MonsterBank (one monster per 5 min) and StepCounter
js/geo.js           GPS distance and watch
js/hand.js          finger-gun gesture (MediaPipe Hands) — removed by WP3
js/scene/*          view.js, scene-model.js, placement.js, depth-fit.js, depth-client.js (WP1/WP2, v13)
js/render/matte-layer.js  hides virtual things behind real silhouettes (WP1, v13)
js/depth-worker.js  Depth Anything V2 Small (v13)
js/game/scores.js   leaderboard from hit events (v12)
js/debug.js         ?debug=1 overlay (v12)
vendor/             firebase.bundle.js, human.esm.js, three.bundle.js (r170), ort/ (onnxruntime-web 1.20.1, WASM only),
                    mphands/ (removed by WP3), face-api.esm.js (dead, removed by WP0)
models/             blazeface, facemesh, faceres, antispoof (Human); w600k_mbf.onnx (ArcFace);
                    yolov8n-seg.onnx; plus dead files removed by WP0
firestore.rules, firebase.json, .github/workflows/deploy-rules.yml   rules and their automatic deploy
```

### Game screen layers (bottom to top, all full-screen in `#screen-game`)

| Element | Content |
|---|---|
| `#game-video` | Back camera, `object-fit: cover` |
| `#world-canvas` | three.js: monsters, orbs, shadows (transparent background) |
| `#gun-canvas` | The pistol (separate three.js renderer) |
| `#game-canvas` | 2D: tags over people, bullets, effects |
| DOM | HUD, health, feedback, death overlay, floor calibration, buttons |

### Loops

| Loop | Where | Rate | Does |
|---|---|---|---|
| Render | `renderLoop()` in `app.js` (requestAnimationFrame) | 60 fps target | reprojects tags by gyro, `world.render`, occlusion, HUD, bullets |
| Detect | `detectLoop()` in `app.js` | as fast as the models allow, a few per second on a phone | `detectScene` → faces + persons + screens + furniture masks → tracker → anchors |
| 1 s timer | `syncMonsters`, `tickLife` | 1 Hz | monster bank, death countdown, healing |
| 20 s timers | `refreshCandidates`, `syncLoot` | 0.05 Hz | nearby players, loot bags |
| Firestore listener | `listenForHits` | events | incoming hits on me |

### Coordinates (get these wrong and everything drifts)

- **Video pixels**: the camera frame (for example 1080×1920). Detections are in video pixels.
- **Screen pixels**: CSS pixels of `#screen-game`. `geometry()` in `app.js` returns `{ox, oy, scale, dw, dh}`
  for the `object-fit: cover` mapping: `screen = offset + video × scale`.
- **World**: three.js, meters, y up. The camera sits at `(0, floorHeight, 0)` and only rotates
  (device orientation, delayed by `CONFIG.videoLatencyMs` to match the camera preview). The floor is the plane y = 0.
  `World3D.getQuaternion()` gives the camera rotation "now"; every detection stores the quaternion of its frame
  so it can be reprojected later (`World3D.reproject`).
- Camera vertical field of view of the **full video frame**: `CONFIG.cameraVfovDeg` (68°). The world
  camera's fov is derived from it and the cover crop in `World3D.resize`.

### Data model (Firestore)

```
players/{pid}   pid = "p_" + first 12 bytes of SHA-256("facetag:" + normalized phone)
                name, authUid (current anonymous Firebase uid), phoneLast4, available, lat, lon,
                signatureEnrolled[], signatureAssisted[], signatureRecent[] (int8 base64), signatureAge,
                signatureModel, downUntil (ms), migratedTo (legacy docs only)
hits/{id}       shooterId, shooterName, targetId, targetName, kind, points, seen, at (ms), createdAt,
                steal (bool), lootId. kinds: player-wound, player-kill, npc, monster, monster-death, loot
loot/{id}       victimId, victimName, lat, lon, at, createdAt, claimedBy, claimedAt
```

Scores are recomputed on each phone from the whole `hits` collection (`computeScores` in `app.js`).

### Known debts (ranked)

1. `app.js` and `world3d.js` are too big and mix layers. New features must not make this worse (§3).
2. Placement of virtual things is guesswork from 2D boxes (`World3D.addCover`, `_anchorPose`,
   `generate`). Replaced by WP2.
3. Occlusion repaints camera pixels on a canvas sized in CSS pixels (`paintFurniture` in `app.js`),
   so on a ×3 screen the repainted furniture is blurry and visibly different from the video. Replaced by WP1.
4. The automated tests live outside the repo (in the author's sandbox). Fixed by WP0.
5. `computeScores` reads every hit ever recorded: cost grows forever. Acceptable below ~5,000 hits;
   then move to per-player counters. WP5 already stores XP as a counter.
6. Nearby players are polled every 20 s, so `downUntil` (and the WP5 shield) can be up to 20 s stale. WP5 §6 fixes it.
7. Clock skew between phones is ignored (`downUntil`, cooldowns). Tolerated; noted where it matters.

## 2. Target structure — five layers

Dependencies point **downward only**. A lower layer never imports a higher one.

```
5 Presentation   three.js world, mattes, pistol, 2D FX, HUD, audio          js/render/*, js/ui/*
4 Game           rules: monsters, combat, shooting, progression, spells      js/game/*
3 World model    tracks, anchors, scene (mattes, scans, spots), placement    js/scene/*, js/tracker.js
2 Perception     faces, identity, persons/segmentation, depth                js/face.js, js/*-worker.js
1 Platform       camera, orientation, motion, GPS, storage, Firestore        js/platform/*, js/firebase.js
```

Rules:

1. **Game logic never reads raw detections.** It asks the world model ("what is at this screen point",
   "give me a hiding spot", "is this point hidden"). This is what lets a native port swap layers 1–3.
2. **Layer 4 is pure where possible.** Damage, hit chance, XP, mana, monster bank: plain functions of
   `(state, input, config, now)` with no DOM, no three.js, no `Date.now()` inside. They get unit tests.
3. **Layer 5 holds no rules.** If a number changes who wins, it is not in a render file.
4. **One owner per piece of state.** `SceneModel` owns mattes/scans/spots; `World3D` owns meshes;
   the game session owns hp/mana/xp. Others read through functions.
5. **Workers for every model.** Main thread budget per frame: 8 ms of JavaScript.
6. New code goes in new small modules (target ≤ 300 lines). `app.js` and `world3d.js` may only shrink.
   Move code out of them when a work package touches it; do not do a big-bang rewrite.

### Target file map (create as work packages need them)

```
js/scene/scene-model.js   SceneModel: anchors, mattes, scans, spots, invalidation     (WP1, WP2)
js/scene/placement.js     pure: validate a spot, pick a spot, pose of a hider         (WP2)
js/scene/depth-fit.js     pure: floor fit of a depth map → meters                      (WP2 tier B)
js/depth-worker.js        Depth Anything V2 Small in a worker                          (WP2 tier B)
js/render/matte-layer.js  depth-only occluders in the three.js scene                   (WP1)
js/render/atmosphere.js   darkness, flashlight, light pools                            (WP4)
js/game/shot.js           pure: charge/aim/spread/damage model                         (WP3)
js/game/shot-input.js     pointer state machine for charge-and-swipe                   (WP3)
js/game/progression.js    pure: xp curve, level, max hp/mana, xp awards                (WP5)
js/game/spells.js         mana, cooldowns, Invulnerable                                (WP5)
js/debug.js               debug overlay and diagnostics export                         (WP0)
probe.html                on-device capability and speed measurements                  (WP0)
tools/test/               test harness, Firebase stub, unit tests                      (WP0)
```

## 3. Performance budgets

Measured with the debug overlay (WP0) on the owner's iPhone, 3 minutes into a game.

| Metric | Budget | If exceeded |
|---|---|---|
| Render frame rate | ≥ 50 fps median, no frame > 50 ms while turning | lower `world-canvas` pixel ratio to 2, then cut effects |
| Detect loop | ≥ 2 results per second | skip age/antispoof frames, lower YOLO rate |
| Depth scan (WP2 B) | ≤ 1.5 s per scan, never during a fast turn, at most one every 2 s | smaller input; if still slow, tier B stays off |
| First load (cold) | ≤ 90 MB total download | no new model above 30 MB without the owner's yes |
| Memory | no reload/crash in a 15-minute session | free textures and scans; cap scans at 8 |
| Heat/battery | subjective: phone warm, not hot, after 15 minutes | lower rates before adding features |

## 4. Failure behaviour (design for it)

| Situation | Behaviour |
|---|---|
| No orientation permission / no gyro | "fallback" world: a single monster in front, no anchoring, no mattes; say so once |
| Model fails to load | That feature is off, the game still starts; error visible in the debug overlay |
| No valid spot | No monster; HUD says it is looking for a hiding place; bank timer keeps the monster owed |
| Player walks (step counter) | Anchors, mattes, scans and spots are marked stale; hidden monsters fade out and re-place |
| Offline / Firestore error | Shots still resolve locally; writes are retried by the SDK; never block the render loop |

## Person detection on the graphics chip (v27)

`yolo-worker.js` tries ONNX Runtime's WebGPU build first (`CONFIG.yoloTryWebGPU`), checks it with one real run, and
falls back to WASM. Owner's iPhone probe (14 Dec): 119 ms vs 320 ms a frame. Same detections on both (checked on a
local photo, 11 of 11 identical). After a crash or an unfinished load (`facetag:crashes`, `facetag:loading`) the app
starts in safe mode: WASM only. The chip in use shows in `?debug=1` as "person model on".
