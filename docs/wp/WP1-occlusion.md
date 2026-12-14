# WP1 — Occlusion without repainting the camera image

**Owner's complaint:** "the bed stops looking real — it becomes virtual and pixelated, not whole like in reality."

**Cause (read from the code, version 11):** to hide a monster behind furniture, `paintFurniture()` in
`js/app.js` copies the furniture's pixels from the video into `#occlude-canvas` and draws them over
the 3D layer. The temporary canvas is sized in CSS pixels and then scaled ×3 on an iPhone, and the
copy goes through a different colour path than the `<video>` element. Any furniture closer than
2.2 m is repainted **entirely**, monster or not. Result: a blurry, slightly off-colour patch the shape of the bed.

**Goal:** the real world is shown only by the `<video>` element. Hiding is done by **not drawing**
the virtual pixels that are behind real things.

**Depends on:** WP0. **Release:** one version.

## Design: mattes in the depth buffer

A **matte** is an invisible shape in the three.js scene that writes depth but no colour. Virtual
objects behind it fail the depth test and are simply not drawn, so the video shows through untouched.

For each silhouette mask from the segmentation worker (furniture and people):

1. **Geometry.** A quad anchored in the world by direction. With `q` = camera rotation of the frame
   the mask came from and the mask's box in screen pixels at that moment, take the four corner rays
   `r_i = world.rayDir(x_i, y_i, q)` and the centre ray `r_c`. Vertices:
   `v_i = cameraPosition + r_i × (D / dot(r_i, r_c))` — a flat quad facing the camera at distance `D`.
   Because the camera only rotates, this quad lands on exactly the same screen pixels as the mask
   whenever the phone looks back in that direction; no per-frame reprojection code is needed.
   UVs: top-left vertex (0,0), bottom-right (1,1).
2. **Texture.** `THREE.DataTexture(new Uint8Array(mask.data.buffer), mask.gw, mask.gh, THREE.RedFormat, THREE.UnsignedByteType)`,
   `magFilter = minFilter = THREE.LinearFilter`, `flipY = false`, `unpackAlignment = 1`, `needsUpdate = true`.
   Dispose the old texture when a matte is replaced.
3. **Material.** `ShaderMaterial` with `colorWrite: false`, `depthWrite: true`, `depthTest: true`,
   `side: THREE.DoubleSide`, `alphaToCoverage: true`. Fragment shader:

   ```glsl
   uniform sampler2D mask; varying vec2 vUv;
   void main() {
     float a = smoothstep(0.40, 0.60, texture2D(mask, vUv).r);
     if (a < 0.02) discard;
     gl_FragColor = vec4(0.0, 0.0, 0.0, a);
   }
   ```

   `alphaToCoverage` with the renderer's MSAA (`antialias: true`, already set in `World3D._init`)
   softens the cut edge. If it produces dotted edges on some device, fall back to `discard` below 0.5
   and `alphaToCoverage: false` (config key `matte.softEdge`).
4. **Order.** `mesh.renderOrder = -10` so mattes are drawn before every virtual object. They do not cast or receive shadows.
5. **Distance `D`.**
   - Furniture: the anchor's distance (`anchor.dist`, already estimated in `World3D.addCover`).
   - Person: where the bottom of the person's box meets the floor if it is inside the frame; else
     `1.7 m × focalPx / boxHeightPx` when head and feet are visible; else 2.0 m (`matte.personDefaultDist`).
   The rule that results: a virtual thing farther than a real object and behind its silhouette is hidden;
   a virtual thing nearer than it is drawn in front. This replaces the special "near furniture" pass.

### Where the code goes

- New `js/render/matte-layer.js`: `class MatteLayer { constructor(scene, camera); upsert(id, {corners, centerDir, dist, mask}); remove(id); clear(); }`.
  It only builds and updates meshes.
- New `js/scene/scene-model.js`: `class SceneModel` owns the list of mattes as data
  (`{id, kind: "furniture"|"person", anchorId, dist, centerDir, right, up, halfW, halfH, mask: {gw, gh, data}, at}`),
  decides lifetimes, and answers `isHidden(ray, dist)`. `World3D` (or the game loop) pushes its
  mattes into `MatteLayer` once per detect result, not per frame.
- Move `addCover` and the `anchors` array out of `World3D` into `SceneModel` in this work package
  (WP2 needs them there). `World3D` keeps `rayDir`, `reproject`, rendering and monsters. Rename `_rayDir` → `rayDir` (public).

### Lifetimes (new keys under `CONFIG.matte`)

| Key | Value | Meaning |
|---|---|---|
| `furnitureMaxAgeMs` | 60000 | a furniture matte not refreshed for this long while its direction is on screen is dropped |
| `personMaxAgeMs` | 700 | people move; an older person matte is dropped (was `personMaskMaxAgeMs`) |
| `stepsToInvalidate` | 2 | this many steps within 3 s (from `StepCounter`) drops **all** furniture mattes and anchors: the player moved, directions are wrong |
| `softEdge` | true | see material |
| `personDefaultDist` | 2.0 | meters |

A furniture matte whose direction is off screen does not age (the room did not change because the player looked away).

A monster that hides behind an anchor is rendered only while that anchor has a live matte;
otherwise `m.group.visible = false` (this rule exists today inside `drawOcclusion`; move it to the
monster update in `World3D`, asking `SceneModel`). When its matte is dropped for good, the monster
relocates with the normal teleport puff.

### Hit testing

`SceneModel.isHidden(ray, dist)` — pure, unit-tested: for every live matte with `matte.dist < dist`,
intersect the ray with the matte's plane, convert to UV, sample `mask.data` (nearest); hidden if > 127.
`targetUnderCrosshair()` in `app.js` uses it for monsters (replacing `hiddenAt`): a shot at the hidden
part of a monster hits the furniture, not the monster.

### Remove

`#occlude-canvas` (HTML, CSS, `resizeCanvas`), and from `app.js`: `drawOcclusion`, `paintFurniture`,
`makeMaskCanvas`, `maskNow`, `hiddenAt`, `occ`, `game.personMasks`. From `world3d.js`: `occluders`,
`nearFurniture`, `maskCanvas`. From `config.js`: `nearFurnitureMeters`, `maskMaxAgeMs`, `personMaskMaxAgeMs`.

### Stop-gap for "monster inside the bed" (until WP2)

In the table of furniture kinds (`COVER_KINDS`, moving to `scene-model.js`): `bed` and `potted plant`
still create mattes (they hide things behind them) but are **not hiding spots**. Add a flag
`hideSpot: false` to those two kinds and filter in `_hidingSpots`. Disable the `side` pose entirely
in this release (`monsterPeekSideChance: 0`); WP2 brings it back with validation.

## Tests to add

Use the synthetic room and `__ft.injectScene` from WP0 (no models needed).

1. **Pixel test.** Inject the couch mask; place a monster behind the couch; call `world.render` and read
   the world canvas in the same task (`toDataURL`). Inside the mask shrunk by 2 mask cells every pixel
   has alpha 0; above the couch's top edge, where the monster is, alpha > 0.
2. **No repaint.** Reading the video for measurement is fine (model input in `face.js`, the 16×16 light estimate in `World3D._estimateLight`); drawing it onto a visible canvas is not. In the game render path there is no `drawImage` whose source is the game video
   (assert by a source check in a unit test: the string `drawImage(video` does not occur in `app.js` outside the capture screen functions, and `occlude` occurs nowhere).
3. **Rotation.** Turn the fake gyro 10° in yaw: the cut edge on the world canvas moves by the same
   screen distance as `world.reproject` predicts for the mask centre (±3 px).
4. **In front stays visible.** A prop 1 m closer than the couch and overlapping its silhouette is fully drawn.
5. **`isHidden` unit tests**: inside mask and farther → true; inside mask and nearer → false; outside mask → false.
6. **Walking.** Simulate 2 steps: furniture mattes are gone and anchored monsters are invisible until re-detected.
7. **Bed is not a spot.** Inject only a bed mask: no monster is placed at it.

## Acceptance

- [ ] All tests above pass; screenshots reviewed.
- [ ] `#occlude-canvas` no longer exists.
- [ ] Frame rate in simulation is not lower than before (compare the debug overlay number on the same scene).
- [ ] Owner check: point the phone at a sofa and a bed with no monster nearby — the furniture looks exactly
      like the rest of the picture. With a monster behind the sofa, the cut follows the sofa's outline and
      the sofa itself is sharp.

## Out of scope

Deciding **where** things may stand (WP2). Depth from a depth model (WP2 tier B) — but keep
`MatteLayer` generic: WP2 adds a second kind of occluder (a depth mesh) to the same layer.

## As built (version 13)

- `js/render/matte-layer.js` (MatteLayer), `js/scene/view.js` (View: screen ↔ direction; `sampleMask`, `maskBoxNow`),
  `js/scene/scene-model.js` (SceneModel owns anchors, person mattes, scans, spots). `World3D` calls
  `matteLayer.sync(sceneModel.mattes(view, now))` every frame; rebuilding happens only when a mask version changes.
- The shader uses a hard `discard` below 0.5 (no alpha-to-coverage); config key `matte.softEdge` was not added.
- Furniture freshness differs from the plan: a matte is trusted while on screen if re-detected within
  `scene.onScreenGraceMs` (4 s); off screen it does not age; it is dropped after `scene.dropAfterMs` (20 s) on screen.
  A monster whose cover is not trusted is hidden, and leaves after `scene.spotLostMs` (3 s).
- Walking: `walk.steps` (2) steps within `walk.windowMs` (3 s) → `sceneModel.invalidate()`.
- Tests: `tools/test/unit/scene.test.mjs`, `tools/test/e2e/occlusion.py` (pixel test: 0 monster pixels drawn inside the
  sofa silhouette; about half drawn above it).
