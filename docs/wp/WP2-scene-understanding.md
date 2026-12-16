# WP2 — Scene understanding and placement

**Owner's complaints:**
- "The monster hides *inside* the bed and sometimes is not seen. It should hide under, beside, above or
  behind — not behind a whole bed, inside it, showing half. That is not realistic."
- "Placement of everything we add is not good enough. I want the camera's reality recognised: that
  behind the table there is room and something (a flower, a monster) can be put there. We control
  when and how many — **if we are not sure enough, do not place at all**."

**Cause (version 11):** a hiding place is guessed from a 2D box: `World3D._anchorPose` puts the monster
on the ray through the top-centre of the furniture's box and assumes the furniture's silhouette
covers the hidden part. For a bed seen from above, a sofa corner, or an L-shaped outline that
assumption is false. Props are scattered around the player at start (`World3D.generate`) with no
knowledge of the room at all.

**Goal:** one module decides where virtual things may stand. Every placement is **validated against
what the camera actually saw**, gets a confidence, and is refused below a threshold.

**Depends on:** WP0, WP1. Two tiers:
- **Tier A** — uses only what exists (segmentation masks + gyro + floor height). Do this first. One release.
- **Tier B** — adds a depth model, turning masks into real 3D knowledge. Gated on device measurements. Three releases.

Both tiers put their logic in `js/scene/placement.js` (pure functions, unit-tested) and
`js/scene/scene-model.js` (state). `World3D` keeps only "put this mesh at this pose".

---

## Shared concepts

**Spot** — a validated place for one virtual thing:

```js
{ id, pose: "over"|"side"|"on"|"under"|"open"|"crate",   // see 03-game-design.md §3
  anchorId,            // the real object it relies on (null for open/crate)
  dir, dist,           // unit direction from the player and distance in meters of the standing point
  hideFraction,        // part of the thing's height that is behind the real object (0 for on/open)
  side,                // -1 | +1 for "side" pose
  maxHeight, maxWidth, // largest thing that fits, meters
  confidence,          // 0..1
  seenAt, source: "A"|"B" }
```

**Request → answer.** The game asks `scene.requestSpot({ kind: "monster"|"prop", height, width, preferInView })`.
The answer is a spot or `null`. `null` is a normal answer: the caller waits and asks again later.
The game never places anything itself.

**Confidence gate.** `spot.confidence ≥ CONFIG.spot.minConfidence` (0.6) or it is not returned.
Write the refusal reason to the debug overlay (`debug.set("lastRefusal", …)`): the owner will send
screenshots, and "why is there no monster" must be answerable from one.

**Invalidation.** `scene.invalidate("walk")` (2 steps in 3 s) drops anchors, mattes, scans and spots.
Things standing on dropped spots fade out (300 ms) and ask for a new spot.

**Budget of virtual things** (new keys): `props.max` 3 in tier A, 6 in tier B; monsters as owed by the bank.
`World3D.generate()` no longer creates clusters at start. Props appear one at a time as spots are validated.

---

## Tier A — validation from silhouettes

### A1. Candidates along the real outline

For an anchor whose kind allows hiding (`couch`, `chair`, `dining table`; not `bed`, not `potted plant`),
with a live matte mask (`gw × gh` grid inside its screen box):

- **Top contour:** for each column, the first row from the top where the mask is set (> 127).
- **`over` candidate:** a run of adjacent columns whose top-contour rows differ by ≤ 1 cell from
  their neighbour, at least as wide as the thing needs (its on-screen width at the standing distance).
  The candidate's edge point `E` is the run's centre column at its contour row.
- **`side` candidate:** the same on the left and right contours (first/last set column per row): a run
  of rows where the contour column differs by ≤ 1 cell, at least 0.9 × the thing's on-screen height.

### A2. Pose

Standing distance `Dm = max(anchor.dist + spot.behindGap, monsterMinDist)` (`spot.behindGap` 0.4 m).
On-screen size of the thing: `sizePx = focalPx × sizeMeters / Dm`.

- `over`: on the ray through `E`; the thing is positioned so that `hideFraction` (0.6) of its height is
  below `E` on screen. When it rises to shoot, 0.3 of its height more shows.
- `side`: on the ray through the contour run's middle row, shifted sideways so half its width is past the edge.

### A3. Validation (pure function `validateHider(pose, thing, matte, allMattes, cam)` → `{ok, reason, score}`)

Project the thing's bounding rectangle to the screen. Sample a 6 × 6 grid in each part.

1. **Hidden part is really covered:** ≥ 90% of samples of the hidden part lie inside this matte's mask. (`spot.coverMin` 0.9)
2. **Visible part is really visible:** ≥ 85% of samples of the visible part lie outside every matte nearer than `Dm`. (`spot.exposeMin` 0.85)
3. **Enough solid object below the edge** (`over`): the mask is set continuously below `E` for at least the hidden height. Stops "floating cut" when the object is thin there.
4. **Physically plausible feet** (`over`): the height above the floor of the thing's feet implied by the pose is within `[spot.feetMin, spot.feetMax]` = `[−0.5, +0.3]` m. Stops a thing hanging in the air behind a low object seen from above.
5. **Not looking down onto a surface:** elevation of the ray through `E` ≥ `spot.minEdgeElevationDeg` (−25°).
6. **On screen with margin:** the thing's rectangle is at least 60% inside the screen for the camera rotation of the last detection (so the validation saw it).
7. **Stable anchor:** the anchor was detected ≥ 3 times, its last two masks overlap (after reprojection) with IoU ≥ 0.7, detection score ≥ 0.5.

`score` = minimum of the seven tests mapped to 0..1 (1 at comfortably passing, 0 at the limit).
If the centre candidate fails, try up to 4 other positions along the run; then refuse.

Re-validate a used spot on every new mask of its anchor. Two failures in a row → the thing leaves (teleport puff).

### A4. Free floor for props and virtual crates

`SceneModel` keeps a polar grid around the player: yaw bins of 10°, distance bins of 0.5 m from 1.5 m to
`spot.propMaxDist` (2.8 m in tier A — near floor is the only floor we can trust without depth).
For each detect result, each cell whose floor point is on screen is marked:
`blocked` if the point is inside any furniture/person mask grown by 3 cells (sticky: once blocked, stays blocked until invalidation);
otherwise its `free` counter goes up. A cell is usable when `free ≥ 3` and never blocked.

- `open` spot (props only, tier A): a usable cell, also requiring the four neighbour cells usable.
- `crate` spot (monster fallback): a usable cell at ≥ 2 m; the game places a virtual crate there and the
  monster behind the crate. Both are virtual, so the occlusion is exact.
- Monsters prefer real-furniture spots (weight 5) over crates (weight 1).

Tier A cannot see walls or furniture that the model has no class for (cabinets, counters). That is why
props stay within 2.8 m and are few. Say this in the report to the owner; tier B removes the limit.

### A tests

Unit (pure, synthetic masks): rectangle sofa → `over` valid at centre, refused at the edge of an L-shape;
bed-like mask seen from above (edge elevation −35°) → refused by test 5; thin table top (10 cells tall) →
refused by test 3 for a tall monster; side run shorter than the thing → refused; polar grid marks cells
blocked under a mask and never returns them.

Simulation (synthetic room, injected masks): a monster appears behind the box sofa in `over` pose within
10 s; none ever appears at the bed; with no furniture injected the monster appears behind a virtual crate
on free floor; with every floor cell blocked no monster appears and the HUD shows the "looking for a hiding place" text.

### A acceptance

- [ ] Tests pass; screenshots reviewed (monster edge follows the sofa top; nothing at the bed).
- [ ] Debug overlay draws candidate spots (green = valid, red = refused with reason).
- [ ] Owner check in two rooms: no monster cut in mid-air, none inside the bed, props only on near floor.
      Ask for `?debug=1` screenshots of anything that looks wrong.

---

## Tier B — real depth

### B0. Go / no-go (read `docs/device-reports/`)

Start tier B only if, on the owner's iPhone, the depth model runs at ≤ 1,500 ms median per scan for the
chosen input size and the model file is ≤ 30 MB (or the owner agrees to more). If not, stop and report; tier A stays.

### B1. Depth scans (release 1: no gameplay change, debug view only)

- **Model (already in the repo since version 12):** `models/depth_anything_v2_vits_q8.onnx` — Depth Anything V2
  **Small** (Apache-2.0), 27 MB, 8-bit, fixed input `[1, 3, 448, 252]` (portrait). How it was made:
  `tools/models/README.md`. Speed on the owner's iPhone: `docs/device-reports/`.
- **Runtime:** new `js/depth-worker.js` (same pattern as `js/yolo-worker.js`). Try the WebGPU
  execution provider first (vendor the WebGPU build of `onnxruntime-web` 1.20.1 from npm into
  `vendor/ort/`; check the package's `dist/` for the exact file names), fall back to WASM.
  Feature-detect; never assume WebGPU works because `navigator.gpu` exists — run one inference and catch.
- **Input:** resize the frame to 252 wide × 448 high (the camera frame has the same 9:16 shape, so no letterbox), RGB, ImageNet mean/std
  (0.485, 0.456, 0.406 / 0.229, 0.224, 0.225). Output: one float per pixel, **relative inverse depth**
  (bigger = nearer, unknown scale and shift).
- **When to scan** (`CONFIG.scan`): game start; when the phone has been steady (< 10°/s) for 400 ms and
  the view centre is > 25° from every scan newer than 20 s; after invalidation. Never above
  `fastTurnDegPerSec`. At most one scan per 2 s. Keep at most 8 scans (replace the one nearest in direction).
- **Calibration to meters — the floor fit** (`js/scene/depth-fit.js`, pure):
  for pixel `p`, let `d_c = (x_n, y_n, −1)` be its ray in camera space
  (`x_n = (u − 0.5) × 2 tan(hfov/2)`, `y_n = (0.5 − v) × 2 tan(vfov/2)`, with the **video frame's** fov),
  `r_w = q × normalize(d_c)` its unit ray in the world. If that pixel shows the floor, its z-depth is
  `Z = h × (1/|d_c|) / (−r_w.y)` where `h` is the camera height, so its inverse depth is
  `invZ_floor(p) = (−r_w.y) × |d_c| / h`.
  The model's output `s(p)` relates to true inverse depth by `invZ = a × s + b`.
  Find `a, b` by RANSAC over pixels with `r_w.y < −0.15` that are not inside a person mask:
  200 iterations, 2 random pixels each, inlier if `|a s + b − invZ_floor| < 0.08 × invZ_floor`; refit by least squares on the inliers.
  Accept when `a > 0`, candidates ≥ 300 and inliers ≥ 25% of candidates. Outputs:
  `Z(p) = 1 / (a s(p) + b)` clamped to 0.3–12 m, `floor(p)` = inlier, `quality` = inlier share.
  A scan that fails the fit is discarded (no floor in view → no knowledge from this view; that is fine).
- **Debug view:** with `?debug=1`, a button cycles: off → depth as colours over the video → floor inliers in green.
  This is how the owner shows us whether depth matches his room.

Quality gate (release 1): on the synthetic room, after the floor fit, median relative error of `Z`
against `room-depth.json` ≤ 20% over furniture and floor pixels, and the floor mask covers ≥ 80% of
the true floor pixels. On real photos in `tools/test/private/` (if present) save the debug images and look at them.

### B2. The real world as an occluder mesh (release 2)

Turn each accepted scan into a grid mesh in world space and add it to `MatteLayer` (colour off, depth on):

- Grid 126 × 224 vertices (every 2nd pixel); vertex = `cameraPosition + q × (Z × d_c)`; 32-bit indices.
- **Bias:** multiply `Z` by `1 + scan.occluderBias` (0.08) for the mesh, so only things clearly behind the real surface are hidden.
- **Drop** triangles (a) whose three vertices are all floor inliers (virtual feet and shadows live on the floor; the floor must not fight them),
  (b) whose vertices' depths differ by a ratio > `scan.jumpRatio` (1.25) — these span a depth edge; the segmentation mattes from WP1 seal known furniture edges, and a one-cell gap elsewhere is acceptable.
- People stay as WP1 mattes (they move; scans are too slow for them).
- Remove a scan's mesh when the scan is replaced or invalidated.

Tests: synthetic room — a virtual ball placed 0.5 m behind the sofa box is hidden where the sofa covers it
and visible beside it; a ball 0.5 m in front is fully visible; a ball on the floor has an uncut bottom.

### B3. Spots from geometry (release 3)

From each accepted scan (and confirmed by a second scan or by a segmentation anchor — see confidence):

- **Depth edges.** Between vertical neighbours where the upper pixel is farther: `Z_far / Z_near ≥ 1.35`
  and `Z_far − Z_near ≥ 0.6 m` → a *top edge* (something can stand behind and look over). Between
  horizontal neighbours with the same thresholds → a *side edge*. Group edge pixels into runs; keep top
  runs ≥ 0.35 m wide and side runs ≥ 0.5 m tall (in meters at `Z_near`).
- **`over` / `side` spot:** standing point at `Z_near + clamp((Z_far − Z_near)/2, 0.35, 0.8)` on the ray of the run's middle.
  Requirements: the gap `Z_far − Z_near` ≥ the thing's width + 0.3 m (there is room — **this is the
  "there is space behind the table" test**); real height of the edge above the floor between 0.35 and 1.3 m
  (`over`); the feet land within ±0.15 m of the floor plane (the monster really stands on the floor now —
  no cheat); then the same sampled coverage tests as A3, done against the occluder mesh by rendering or ray tests.
- **`on` spot:** connected patches of vertices with height 0.3–1.1 m and surface normal within 20° of up,
  at least 0.5 × 0.5 m → the thing stands on the patch centre, fully visible (bed, sofa seat, table).
- **`open` spot:** floor-inlier cells (0.5 m) with free space above them for the thing's height and nothing real between camera and cell. Distance limit rises to 5 m.
- **`under` spot (stretch, only if the rest is solid):** a floor-inlier region seen *below* a `dining table`/`chair` mask and inside its box.
- **Confidence** = `scan.quality` (scaled so 0.25 → 0, 0.6 → 1) × edge strength (ratio 1.35 → 0.5, ≥ 2 → 1) ×
  confirmation (1 if a second scan from ≥ 5° away finds the same spot within 0.3 m, or a segmentation
  anchor lies on it; else 0.5). With the 0.6 gate, an unconfirmed spot is never used.

Tier A's rules remain as the fallback in directions that have no accepted scan.

Tests: synthetic room — spot behind the sofa exists only when the wall is ≥ 1.3 m behind it (make two
room variants: sofa against the wall → no `over` spot; sofa 1.5 m from the wall → spot); `on` spot found
on the bed top; no spot anywhere inside the bed's volume; table against a wall yields no `over` spot.

### B acceptance (each release)

- [ ] Its tests pass; screenshots reviewed.
- [ ] Budgets of `02-architecture.md` §3 hold with scans running (frame rate while a scan runs must not drop below 40 fps: the model is in a worker; frame grabbing for it must take < 4 ms on the main thread).
- [ ] Owner check with `?debug=1`: depth colours follow his furniture; floor is green where the floor is;
      monsters stand only where a person could stand or sit.

## Out of scope

Tracking the player's position while walking (needs native AR). Recognising furniture classes beyond
what YOLO knows. Lighting from depth (WP4 tier 2 uses the mesh this package builds).

## As built (version 13)

Implemented: tier A (A1–A3 for `over`, `side`, `under`), B1 (scans + floor fit), and from B3 the `open` floor spots
(props) and a `crate` fallback. Changes from the plan, each for a reason found in testing on the owner's footage:

1. **Feet always on the floor.** The old code sank monsters into the floor to control how much was hidden. Now a
   monster stands on the floor (or hovers at its own height) at distance D behind the furniture; D is searched from
   `near + kind.depth + radius` outward and the **nearest** D that passes validation is used (natural "right behind it").
2. **Own cover only.** Coverage counts only the silhouette of the spot's own anchor. Any other silhouette (a person,
   other furniture) covering more than `spot.blockedMax` (8%) of the thing refuses the spot. (A monster had been
   accepted "behind" a person sitting on a sofa.)
3. **Floor fit can mistake a horizontal surface for the floor** (a sofa seat or table top fits the same model at
   another scale). Defences: furniture/person silhouettes are excluded from the fit; floor inliers must fill
   `scan.bottomFloorShare` of the bottom 15% of the frame; and `sceneModel.scanAgrees(scan)` compares furniture
   distances from depth with the floor-contact estimate — more than `scan.maxScaleError` (25%) median error drops the scan.
4. **Depth use in validation:** visible samples must not have a real surface in front (`depthInFrontMax`), and the
   median real distance behind the visible part must exceed `dist + radius + spot.roomBehind` ("room behind").
   Without depth, `over` and `side` are still allowed (×`noDepthFactor`); `under`, `open`, `crate` need depth.
5. **Crate fallback** (`World3D._crateCover`): no furniture spot → a virtual crate/barrel on depth-confirmed floor and the
   monster behind it.
6. The depth model was re-exported at 448×252 and quantized (27 MB); see `tools/models/README.md`. The worker tries
   WebGPU and falls back to WASM; depth switches itself off if scans take more than `scan.disableAboveMs`.

Not done yet (next steps for this package): B2 (scan → occluder mesh, so unknown objects like a sideboard also hide
things), B3 `over`/`side` spots found from depth edges (would let monsters hide behind a sideboard or a wall corner,
which YOLO cannot name), `on` pose (standing on a bed/table top).

Measured in simulation (desktop CPU, single thread): depth scan ≈ 2.5–3 s per frame in the browser; YOLO-seg ≈ 0.65 s.
The owner's iPhone numbers come from `probe.html` → `docs/device-reports/`.

## Changed in version 20 (owner, 14 Dec): monsters stand whole

"It looks ridiculous that it is cut in half and sometimes in the middle of furniture." All furniture kinds now use
only the `beside` pose (`scene-model.js` `_candidates`): on the floor just outside the furniture's left or right edge,
`spot.besideGap` (0.12 m) away, level with its front (from `near` to `near + 0.6 × depth`). Allowed hidden share
0–5% (`spot.hidden.beside`), no other silhouette in front, depth optional (`allowWithoutDepth.beside`). Open floor
confirmed by a depth scan is also allowed (`allowOpen`). The over/side/under code stays but no furniture uses it.
Monster timer 1 minute (`monsterGrantMs`), and a 👾 button grants a monster now (`MonsterBank.grantNow`).
Person hit zone narrowed (`hitZone` in `app.js`), `personMinScore` 0.45, `npcMinFrames` 3; the lock beep sounds only
on a shootable target.

## Changed in version 26 (owner, 16 Dec): monsters out of view

`SceneModel.awaySpot` places a monster 70–180° around from where the phone looks, 1.8–3.5 m away, pose `away`
(`spot.awayMinDeg/MinDist/MaxDist`). `World3D.spawnMonster` uses it for `monsterAwayChance` (0.6) of spawns, and
whenever nothing in view fits (so a monster always exists). It is checked against the real room only when it comes
into view (`revalidate`; a bad place → beside furniture in view, or out of view again). An `away` monster does not hop
until it has been seen. Search cues: the growl is panned by `bearingOf` (also behind you), and after
`monsterHintAfterMs` (25 s) unseen an arrow pulses at the screen edge (`drawMonsterHint`).
