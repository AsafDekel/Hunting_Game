# WP4 — Atmosphere: a dark world

**Owner's request:** "A little shading on the screen. The data analysis must run on a clean picture,
but the player should see a darker screen — much more interesting to play. If it can be done well and
stably, even places of light (a simulation of fluorescent lights along the augmented reality). If it
cannot be done well, only darkness."

**Depends on:** WP0. Tier 2 also needs WP2 release B2 (the scene mesh). Numbers: `03-game-design.md` §7.

## Principle

Perception reads frames straight from the `<video>` element (`js/face.js`), which nothing here changes.
Darkness is a separate layer **above the video and below the virtual world**. Never use a CSS `filter`
on the video (it works, but then the layer cannot have holes of light).

Layer order after this package: video → **darkness** → world canvas → pistol canvas → 2D canvas → HUD.

## Tier 1 — darkness and a flashlight (one release)

### 1.1 The darkness layer

`<div id="darkness">` right after `#game-video`, full-screen, `pointer-events: none`, with

```css
background: radial-gradient(circle at var(--tx, 50%) var(--ty, 50%),
  rgba(4, 8, 20, var(--a0)) 0,
  rgba(4, 8, 20, var(--a0)) calc(var(--r) * (1 - var(--soft))),
  rgba(4, 8, 20, var(--a1)) var(--r));
```

`--a1` = darkness level, `--a0` = darkness inside the flashlight (`dark.torchCenter`, 0.10),
`--r` = `dark.torchRadius` × screen height, `--soft` = `dark.torchSoft`. New module
`js/render/atmosphere.js` sets the variables once per frame (cheap: four `style.setProperty` calls, only when values change).

- **Flashlight position:** screen centre, pulled toward the WP3 aim marker by `dark.torchFollow` (0.35) while aiming; eased (factor 0.2 per frame).
- **Adaptive level:** the room may already be dark. `World3D._estimateLight` already computes the video's
  brightness once a second (local `lum`, 0..1); store it as `world.brightness`. Effective level = `dark.level × clamp(brightness / 0.35, 0.4, 1)`. A dark room gets less added darkness, so the screen never goes black.
- **Flicker** (`dark.flicker`, default true): every 8–20 s, two dips of 120 ms where the level rises by 0.12.
  Keep it this mild: no strobing, never more than 3 changes per second.
- **Hit feedback** stays readable: `#hurt-layer` and `#game-flash` are above the darkness.

### 1.2 The virtual world must live in the same darkness

In `World3D` (dark mode on):
- multiply hemisphere/ambient light by `dark.worldLight` (0.45);
- add a `THREE.SpotLight` at the camera, pointing along the view (and toward the aim marker), angle matching the
  flashlight circle (`atan(torchRadius × tan(vfov/2) × 2)`), soft edge, so monsters inside the circle are lit and those outside are dim;
- monsters' eyes and the energy balls are emissive already — they must stay bright outside the circle (this is the look);
- contact shadows on the floor: reduce opacity by half (in the dark they read as black blobs).

The pistol canvas: lower its hemisphere light to 0.7 so it does not look pasted on.

### 1.3 Setting

Home screen toggle "מצב חושך" (default on), stored in `localStorage["facetag:dark"]`. Read at game start.

### Tier 1 tests and acceptance

- Unit: effective level function (bright room → `dark.level`; brightness 0.1 → `dark.level × 0.4`).
- Simulation: screenshot with dark on vs off — mean brightness of the video area outside the flashlight
  drops by 45–70%; inside the flashlight by < 20%; the world canvas pixels of a monster inside the circle are
  brighter than the same monster outside it; detections per second unchanged (±10%) between on and off.
- [ ] `grep -n "filter" style.css` shows no filter on `#game-video` in normal play (the grey "dead" effect may keep its filter).
- [ ] Owner check: is the level right? He asked to send an example picture; if it arrives, match it and note the values chosen.

## Tier 2 — light that falls on the real room (one release, optional)

**Gate:** WP2 B2 is done and the owner's debug screenshots show depth matching his furniture. If the
mesh is poor, lights painted on it look worse than plain darkness — then stop here; tier 1 is the final state.

### 2.1 Darkness on the scene mesh

Replace the flat darkness, where a scan exists, by darkness computed per point of the real surface:

- For each accepted scan, a second mesh with the **unbiased** positions and **all** triangles except the
  depth-jump ones. Material: transparent black, `depthWrite: false`, `depthTest: false`, `renderOrder: -20`,
  drawn in the world canvas before everything else, and writing stencil = 1 (create the renderer with `stencil: true`).
- Fragment alpha = `level × (1 − min(1, L))`, with `L` = sum over lamps of
  `intensity_i × flicker_i(t) × max(0, 1 − |P − P_i| / range_i)²` plus the flashlight term
  `spot(P)` (inside the cone: 1 at the axis falling to 0 at the edge). `P` is the world position (varying).
- Directions with no scan: a full-screen quad at the far plane with the tier-1 formula in the shader
  (uniform darkness + flashlight circle), drawn only where stencil ≠ 1.
- `#darkness` (the CSS layer) is hidden while tier 2 is active.

### 2.2 Lamps

- Up to `dark.lamps.max` (3). A lamp is created when a scan gives a ceiling estimate (points higher than
  2.1 m above the floor with normal near down) or, failing that, at 2.4 m above the floor; horizontally
  1.5–3 m from the player, at least 2.5 m apart. Fixed for the session (dropped on invalidation).
- Look: a 1.2 m emissive tube mesh with a glow sprite. `range` 3.2 m, cold white `#dfeaff`.
- One lamp in three is "faulty": `flicker(t)` drops to 0.2 for 60–150 ms in short random bursts, with a faint buzz sound when it is on screen.
- Each lamp is also a `THREE.PointLight` for the virtual objects, same range and flicker.

### Tier 2 tests and acceptance

- Synthetic room: under a lamp the floor's screen brightness is ≥ 1.8× the brightness 3 m away; the light
  pool stays on the same floor area (±5% of screen height) while the fake gyro turns 20°; a pool crossing the
  sofa bends up its front (pixel on the sofa front is lit when the lamp is within range of that 3D point).
- Frame rate budget holds.
- [ ] Owner check: do the pools look like light on his floor and furniture? If he says no, switch tier 2 off
      by config (`dark.lamps.max: 0`) and keep tier 1.

## Out of scope

Shadows of real objects from virtual lamps. Changing the camera exposure. Night-vision or thermal looks (good later ideas: cheap to add as variants of this layer).

## As built (version 16, tier 1)

- **Changed from §1.1 after the owner's feedback:** the layer uses `mix-blend-mode: color-burn` with colour
  `dark.burnColor` instead of a plain dark gradient, so real light stays bright (see `03-game-design.md` §7).
  The flashlight is the same layer with lower strength (`torchCenter`) inside the circle.
- `js/render/atmosphere.js`: `effectiveLevel`, `burnPreview` (the per-channel curve, for tests), `flickerAt`, class
  `Atmosphere` (`setEnabled`, `update(now, {w, h, brightness, aim})`, writes CSS variables only on change).
- `#darkness` sits right after `#game-video`; hidden while dead (the grey "dead" filter shows instead).
- `World3D.setDark(on)`: world lights and environment × `worldLight`, the pistol × `gunLight`, contact-shadow
  catcher × `shadowOpacity`, a `SpotLight` from the camera; `aimTorch(x, y, radius)` points it at the flashlight centre each frame.
  `world.brightness` is the camera brightness (0..1), measured once a second.
- Home toggle "מצב חושך" (`facetag:dark`, on unless "0").
- Tests: `tools/test/unit/atmosphere.test.mjs` (4); `tools/test/e2e/dark.py` (synthetic grey room with a white "lamp"
  stripe: mid-grey outside the flashlight 50% darker, lamp unchanged, flashlight area 21% darker, the frame the models
  read identical with dark on and off). Saturated test-pattern colours are barely changed by colour-burn: expected.
- Not measured: detections per second on/off on a phone (the models read the same frames, so no change is expected);
  the 3D spot light's look on a real phone. Owner check: is the level right in his rooms? Tune `dark.level` / `burnColor`.
