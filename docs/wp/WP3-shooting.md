# WP3 — Shooting: charge and swipe

**Owner's request:** replace the hand-gesture gun. He offered two options; this package implements
**option A**: hold the phone normally, press the screen to charge the shot's power, then — without
lifting — mark the shot's path, "so power is tied to direction: too much power with too extreme a
direction misses, too little power takes a bit off the damage".

**Depends on:** WP0. **Release:** one version. Numbers: `03-game-design.md` §2 (authoritative).

## 1. What the player does and sees

| Moment | Player | Screen | Sound |
|---|---|---|---|
| Idle | — | small dot at the centre; pistol at the bottom | — |
| Press | finger down on the view | a ring around the centre dot fills with power; the pistol's glow grows | rising hum |
| Full | still holding | ring full, pulsing | hum holds |
| Slide | finger moves ≥ 14 px | power locks (ring freezes). An **aim marker** leaves the centre, moving 1.8× the finger's travel. A **spread circle** around the marker shows how accurate this shot is. A curved streak joins the muzzle to the marker. Marker and circle are green on a target that can be hit, red on one that cannot, white on nothing | soft tick on lock |
| Lift | finger up | bullet flies from the muzzle to a random point inside the spread circle; recoil; impact | shot |
| Dud | lift below 15% power | small "click", nothing fired | click |
| Overheat | holding 2.5 s without sliding | ring bursts, 0.6 s lockout | fizzle |
| Cancel | slide into the bottom 8% and lift | marker fades | — |

The finger never has to cover the target: the marker is offset from the centre, not under the finger.
Turning the phone still moves the world under the marker, so a player can also aim with the body and
use the slide only for fine correction — both work.

First three games: one hint line near the bottom, "החזק לטעינה · החלק לכיוון · שחרר לירי", until the player has fired 3 shots.

## 2. Model (pure) — `js/game/shot.js`

```js
powerAt(heldMs, cfg)                         // 0..1
aimPoint(center, downPt, nowPt, cfg, size)   // screen point, clamped 8 px inside the screen
offsetOf(aim, center, size)                  // 0 at centre, 1 at half the screen width away
spreadPx(power, offset, size, cfg)           // radius in px
impactPoint(aim, spread, rnd)                // uniform in the disc; rnd is injected (tests pass a fixed one)
damageFor(power, cfg)                        // 0.5 | 1.0
quality(power, cfg)                          // "dud" | "weak" | "normal" | "perfect"
```

No DOM, no `Date.now()`, no `Math.random()` inside (inject `rnd`).

## 3. Input state machine — `js/game/shot-input.js`

States: `idle → charging → aiming → (fire | cancel) → cooldown → idle`.

- Listen on `#screen-game` for `pointerdown/move/up/cancel`; track one pointer id; ignore others.
- Do not start when: the event target is a button or inside `.hud`, `#floor-calib` is open, the player is dead,
  a modal is open, or the cooldown is running.
- **Tag taps keep working:** today a tap on a person's tag marks it as a screen (`tagAt` + the canvas click handler in `app.js`).
  Rule: a press that ends within 200 ms, moved < 14 px, and started on a tag is a tag tap, not a shot.
- `charging → aiming` when travel ≥ `shot.lockPx`. Power is frozen at that instant.
- In `aiming`, fire on `pointerup`, or automatically when `shot.aimMs` passes.
- `pointercancel` (system gesture, call) → cancel silently.
- The module emits `onFire({ aim, power })`, `onDud()`, `onOverheat()` and exposes its state for drawing. It does not resolve hits.

## 4. Wiring in `app.js`

- **Fire:** `spread = spreadPx(...)`, `hit = impactPoint(aim, spread, Math.random)`,
  `target = targetUnderCrosshair(hit)`, bullet from `shotOrigin(g)` to `hit`
  (`shootBullet` exists), and on arrival `resolveShot(target, { damage, power })`.
- **`resolveShot` takes damage:**
  - monsters: `World3D.damage(m, now, dmg)` subtracts `dmg` (today it subtracts 1);
  - players: `game.wounds[id] = { damage, lastHit }` accumulates; kill when `damage ≥ CONFIG.hitsToKill`;
    record `player-wound` with a `damage` field; the victim's phone applies
    `max(1, round(ceil(maxHp / 2) × damage))` in `onHit`;
  - NPCs and energy balls: any hit counts.
- **Drawing** (on `#game-canvas`, in `renderLoop`): charge ring, marker, spread circle, streak. Keep it cheap (a few arcs).
- **Pistol:** `ViewGun.setCharge` takes 0..1 instead of a boolean; add `ViewGun.setAim(nx, ny)` that turns the
  pistol a few degrees toward the marker (max 12° yaw, 8° pitch). `ViewGun.muzzleScreen` already gives the bullet's start.
- The pistol view is now always on (also in the no-gyro fallback).

## 5. Remove

- Timing bar: `#timing` markup and CSS, `timing`, `markerPos`, `endTiming`, the two-tap logic in `onFire`,
  `timingZoneWidth`, `timingSweepMs`, `timingTimeoutMs`.
- Fire button `#btn-fire`, `#crosshair`, the aim-mode chip `#btn-aim-mode` and `facetag:aimMode`.
- Hand gesture: `js/hand.js`, `vendor/mphands/` (24 MB), and in `app.js`: `startHandMode`, `handActive`,
  `handBoxPx`, `dropOwnArm`, `beamFrom`, `traceBeam`, `lockedTarget`, `drawHandAim`, `fireHand`; all `hand*`,
  `thumb*`, `aim*`, `recoilDeg` keys in `config.js` that nothing else reads (grep each).
- Bump `CACHE` in `sw.js` (vendor changed). First load gets about 24 MB lighter.

## 6. Tests

Unit (`shot.js`): power is 0 at 0 ms, 1 at `chargeMs`, clamped after; spread equals the worked examples
in `03-game-design.md` §2 (6, 40, 23, 74 px on a 390-wide screen, ±1); `impactPoint` stays inside the disc for
1,000 fixed-seed draws; damage 0.5 below 0.40 and 1.0 at or above; quality boundaries.

Simulation (Playwright mouse = pointer): press 1 s, slide 40 px, release → exactly one bullet, `onFire` power 1;
press 100 ms and release → dud, no bullet; hold 3 s → overheat, then a press within 0.6 s does nothing;
slide to the bottom edge and release → no bullet; two weak hits on a 1-hp monster kill it, one does not;
a quick tap on a person's tag still opens the "is this a screen" flow; pressing a HUD button never charges.

## 7. Acceptance

- [ ] Tests pass; screenshots of ring, marker and spread circle reviewed.
- [ ] No reference to the removed modules remains (`grep -rn "hand\.js\|mphands\|timing" js index.html style.css sw.js`).
- [ ] With `?debug=1` the overlay shows live `power`, `offset`, `spreadPx` (the owner will tune by feel).
- [ ] Owner check: can he hit a monster within his first five shots? Does full power at the screen edge
      usually miss, and a centred shot always hit? His words decide the tuning of `chargeMs`, `aimGain`, `spreadK`.

## 8. Option B ("pizza tray") — parked, with reasons

Holding the phone flat and swiping toward the target is eye-catching, but in this app:
the camera then faces the floor, so the game cannot see or identify the person being shot (no proof of a
hit on a player or NPC); the world has rotation only, so a remembered target direction drifts the moment
the player steps; and switching the phone between "look" and "tray" every shot breaks play.
It could work later for **monsters only** as a special weapon (a "mortar": the monster's last seen direction
and distance are known; swipe direction is compared with it using the compass heading). Do not build it in this package.

## As built (version 14)

- `js/game/shot.js` (pure math) and `js/game/shot-input.js` (pointer state machine on `#screen-game`), wired in
  `app.js` (`startShotInput`, `shotFired`, `drawShotUI`). `CONFIG.shot` holds every number.
- Damage plumbing: `resolveShot(target, {damage})`, `world.damage(m, now, amount)`, player wounds add up
  (`game.wounds[id].damage`), the hit record carries `damage`, the victim loses `pvpDamage(myMaxHp, damage)` (WP5).
- Removed: `js/hand.js`, `vendor/mphands/`, the timing bar, fire button, crosshair element, aim-mode chip and their config keys. `CACHE` is `facetag-assets-v14`.
- The sound named `timingFail` is reused for overheat (only its name mentions timing).
- Tests: `tools/test/unit/shot.test.mjs` (7 tests: power, spread examples, disc, boundaries, input state machine);
  `tools/test/e2e/shooting.py` (aimed full-power shot hits a monster behind the test sofa, quick tap, overheat,
  slide-off cancel, two weak hits kill a 1-hp monster, HUD buttons never charge; saves `out/shooting-aim.png`).
  The e2e sends pointer events from inside the page because the test machine draws ~3 frames a second and real
  mouse moves arrive merged and late.
- Not done: owner check on a real iPhone (§7 last box).

## Changed in version 18 (owner's feedback, 14 Dec)

- Aiming: fixed gain 1.8 → `aimGainFor(power)` (0.55 → 1.25) plus `glideStep` (spring with power-dependent damping)
  in `js/game/shot.js`; `ShotInput.view()` advances the glide each frame and reports `aim` (the sliding circle) and
  `target` (where the finger sends it, drawn as a small dashed ring). Cancel is judged by the finger position only.
- The bullet effect (`js/bullets.js`, removed) became a laser beam (`js/render/laser.js`); a thin aiming laser
  runs from the muzzle to the circle while aiming.
- New rifle and gloved hands in `js/viewgun.js` with generated surface maps (`js/render/surface-maps.js`);
  `tools/test/gun.html` renders it alone for screenshots (`?charge=&lock=&shot=&laser=`).

## Changed in version 19 (owner's feedback, 14 Dec)

- The aim point is hidden after the slide; the lock colour and the gun always refer to the screen centre.
- `glideKickFor` (a push along the slide at lock), `reachFor` (weak shots cannot go far), squared damping curve,
  `aimMs` 1000 and the shot is lost (`onFizzle`) when the player holds past it. `weakBelow` 0.6.
- Tuned with `tools/sim/aim.mjs` (numbers in `03-game-design.md` §2).
- New laser rifle without hands; it follows the phone's tilt and roll (`ViewGun.update`, `pitch`/`roll`).
- Virtual props (plants, crates, barrels, the crate cover for monsters) were removed from `world3d.js`.

## Changed in version 21 (owner's feedback, 15 Dec)

"It just moves in circles." The hidden swinging point (glide, kick, training shots) was replaced by a visible aim
line: `sweepLength`, `sweepHalfMs`, `slideDir`, `aimAlong` in `shot.js`; `ShotInput.view()` returns `dir` and `len`;
`drawAimLine` in `app.js` draws it (and the lesson's demo). Tuned with the rewritten `tools/sim/aim.mjs`.

## Changed in version 22 (owner's feedback, 15 Dec)

The charge ended at any 14 px of drift, and a line of fixed length did not show when to let go. Now the finger draws
the line. `ShotInput` states: idle → charging → drawing → filling; `tick()` runs every frame because a resting finger
sends no events, and touches are judged by `event.timeStamp`. `shot.js`: `moveStart`, `hasSettled`, `linePath`,
`pathPart`, `fillMs`, `timingOf`, `wildEnd`. Removed: sweep line, spread circle, `onFizzle` (four beams now only
when holding too long without drawing).

## Changed in version 23 (owner's feedback, 15 Dec evening)

- Aim = the red dot (end of the drawn line) inside a target's frame (`targetUnderCrosshair(aim)`) when the finger lifts.
- No timing window after the dot: `missChance(fill)` = `missPerDark` (2.5) × the part of the line still dark; the light
  reaching the dot first, or 40%+ still dark, is a sure miss. A miss is a wild shot (`wildEnd`) with a message saying why.
  Lifting without a line is a miss ("noline"). Removed: `hitWindowMs`, `timingOf`, `windowWeakMs/FullMs`, `weakBelow`.
- Damage in health points: `damageFor(power)` = power × `fullPowerHp` (2.5 = a quarter of a top player's 10).
  A player dies when the damage adds up to his `maxHp(level)` (the shooter knows the victim's level); the hit record
  carries `hp`. Monsters: `hp` = size class × `monsterHpPerUnit` (1.5). `hitsToKill` and `pvpDamage` were removed —
  note this replaces "two hits kill anyone" (03-game-design §5): a top player now takes 4 full-power hits.
- The light turns from purple to green as the hit chance rises; the dot flashes in the last 10%.
- `tools/sim/aim.mjs` rewritten for this rule.

## Changed in version 25 (owner, 15 Dec)

The line is drawn where the finger drew it: `linePath(points, size)` no longer moves it to start at the screen
centre. It starts at the first sample of the deliberate move (`moveStart`), and the red dot is where the finger stops.

## Changed in version 26 (owner, 16 Dec): the stop mark

Under the finger the red dot was hidden. Two options, switched in the game with 🎯 (`facetag:aimMarker`):
`cross` (default) — a fluorescent orange bar across the line at the finger, 80 px long; `start` — the red dot at the
line's start, the light runs from the finger back to it. The aim is the finger's stop point either way; the miss rule is
unchanged. `drawAimLine(ctx, view, scale, mode)`.

## Changed in version 28 (owner, 17 Dec): no accuracy part

The owner found both stop marks (v26) awkward and asked to drop the accuracy part: "only the power, and the shot lands
exactly where the finger stops; the power sets how hard it hits".
- `ShotInput`: idle → charging → drawing → idle. Lifting fires `onFire({aim, power})` at the finger's position
  (kept 8 px inside the screen). Lifting without drawing fires where the finger is. No light, no `filling` state.
- `shotFired` in `app.js`: a target under that point is hit for `damageFor(power)`; otherwise a miss that lands there.
- Kept: charge, `minPower` dud, overheat misfire (four beams), cancel zone, tag tap.
- Removed: `fillMs`, `missChance`, `wildEnd`, `hasSettled`; config `fillSlowMs`, `fillFastMs`, `missPerDark`,
  `settlePx/settleMs`, `drawMaxMs`, `wild*`, `short*`; the 🎯 button; `tools/sim/aim.mjs` (it simulated the timing rule).
- Lesson: three steps (hold, slide to the target, lift); key `facetag:shotTutorialSeen28`.

