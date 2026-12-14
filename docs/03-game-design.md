# 3. Game design — rules and numbers

Every number here has a key in `js/config.js`. Keys marked **(new)** are added by the work package named.
Keys not marked exist today with the value shown. Change a number here first, then in the code.

## 1. Targets and rewards

| Target | How it is recognised | Hits to kill | Points | XP (new, WP5) |
|---|---|---|---|---|
| Registered player | face identity (ArcFace) on a tracked person | 2.0 damage (`hitsToKill`), at least 5 s apart (`sameTargetCooldownMs`) | 25 (`points.playerKill`) + up to 5 stolen (`stealPoints`) | wound 5, kill 30 |
| NPC (unregistered person with a body) | person track without identity | 1 hit of any strength | 1 (`points.npc`) | 4 |
| Monster | virtual | its hp: jelly 1, slime 1, puffer 1, imp 2 | 1 (`points.monster`) | 10 |
| Loot monster (carries stolen points) | virtual, gold bag | at least 2 hp | 1 + the stolen points | 15 |
| Monster's energy ball | virtual | 1 hit of any strength | 0 | 1 |
| Yourself (mirror, duplicate account) | identity = me | cannot be hit | — | — |
| Face on a screen / face without a body | screen detection, body rule | cannot become an NPC | — | — |

Unchanged rules: the same NPC cannot pay again for 90 s (`npcKillMemoryMs`); a killed player is
protected from the same shooter for 30 s (`killProtectMs`); a first wound is forgotten after 2 min (`woundMemoryMs`).

## 2. Shooting — charge and swipe (WP3)

Phone held normally. One finger. Replaces the timing bar and the hand gesture.

1. **Press and hold** anywhere on the game view (not on a button or a tag): the weapon charges.
2. **Without lifting, slide** the finger: power locks, an aim marker leaves the screen centre and follows
   the slide (amplified). Turning the phone still moves the world under the marker.
3. **Lift** to fire at the marker.

| Quantity | Rule | Key (new, WP3) | Value |
|---|---|---|---|
| Power `p` | rises linearly 0 → 1 while holding still | `shot.chargeMs` | 900 ms to full |
| Lock | power locks when the finger has moved this far from where it went down | `shot.lockPx` | 14 px |
| Dud | lifting below this power fires nothing (soft click) | `shot.minPower` | 0.15 |
| Overheat | holding without sliding longer than this cancels the shot, 0.6 s lockout. Shown as a misfire: four beams, one to a random point on each side of the screen (v20) | `shot.overheatMs` | 2500 ms |
| Aim window | after the slide starts you must lift within this time, or the shot is lost (no waiting for the swing to settle) | `shot.aimMs` | 1000 ms |
| Aim point | hidden after `shot.trainingShots` (15) guided shots (v20: an explanation with a moving example opens in the first game; "איך יורים?" on the home screen repeats both); nothing on screen shows it then. Where the finger sends it = centre + gain(p) × finger travel, at most reach(p) from the centre | `shot.aimGainMin/Max`, `shot.reachMinPx/MaxPx` | gain 0.55 → 1.25; reach 60 → 320 px |
| Swing | at the slide the hidden point gets a push along the slide (`shot.glideKick` × (0.5 + 0.5p) px/s) and swings around where the finger sends it (`shot.glideOmega` 10 rad/s, ≈ 0.6 s a swing); damping `glideDampMin + (glideDampMax − glideDampMin)(1 − p)²` | `shot.glideKick`, `shot.glideDampMin/Max` | 900 px/s; 0.03 → 0.35 |
| Offset `o` | marker distance from centre ÷ half the screen width (0 = centre, 1 = screen edge) | — | — |
| Spread radius | `shot.spreadBasePx + shot.spreadK × p × o × halfWidth`; the bullet lands at a random point inside this circle around the marker | `shot.spreadBasePx`, `shot.spreadK` | 6 px, 0.12 |
| Damage | weak if `p < shot.weakBelow` → 0.5; otherwise 1.0 | `shot.weakBelow` | 0.60 (v19; was 0.40) |
| Perfect | `p ≥ shot.perfectFrom` and the bullet hits: louder sound, bigger impact, **no** extra damage | `shot.perfectFrom` | 0.95 |
| Rate | minimum time between shots | `attemptCooldownMs` | 400 → 500 ms |
| Cancel | slide into the bottom 8% of the screen and lift | `shot.cancelZone` | 0.08 |

What this gives the player (the owner's intent): full power is only accurate near the centre;
a target near the edge needs less power or turning the phone toward it; too little power still
hits but does half damage. The circle drawn around the marker shows the current spread, so the
trade-off is visible before lifting.

**Difficulty target (owner, 14 Dec):** after learning the technique about 1 shot in 3–5 hits; the centre is precise,
the moment of letting go decides. `tools/sim/aim.mjs` simulates a player who has learned the best moment, with
human timing noise σ 50–70 ms and finger error 5 px + 6%, hit radius 25 px. With the v19 numbers:
full power 37–52% at 30 px from the centre, 30–36% at 90 px, 16–21% at 160 px; p = 0.7: 58–72%, 45–52%, 23–29%;
p = 0.45 (half damage): 91–96%, 73–82%, 41–50%. Moving targets and a moving phone make real play harder.
Change these numbers only together with a new run of the simulation.

The shot is drawn as a laser beam (`CONFIG.laser`, `js/render/laser.js`): width at the muzzle 8 → 30 px with power,
the far end 0.4 of that; it flares in 60 ms (the hit is judged then), holds 160 ms, fades in 280 ms.

Damage bookkeeping: monsters and player wounds accumulate fractional damage. Two weak hits on a
player equal one wound. Any hit on a player starts the 5 s cooldown.

## 3. Monsters

| Rule | Key | Value |
|---|---|---|
| Monsters owed to a player at once | `monsterMax` | 1 |
| Next monster after the last one died | `monsterGrantMs` | 5 min (counts while the app is closed) |
| Walking bonus per step | `stepBonusMs` | 1.5 s sooner |
| Shoots only if the player looks at it | `monsterSightDeg` | within 55° of view centre |
| First shot after being seen / between shots | `monsterFirstShotMs` / `monsterShotMs` | 6–9 s / 10–16 s |
| Warning glow before a shot | `monsterChargeMs` | 850 ms |
| Ball speed, miss chance, max balls in the air | `orbSpeed`, `orbMissChance`, `maxOrbs` | 2.4 m/s, 0.72, 2 |

Where a monster may be (WP2): only at a validated **spot**. Allowed poses:

| Pose | Meaning | Tier |
|---|---|---|
| `over` | stands on the floor behind something, top third visible over its top edge; rises to shoot | A |
| `side` | stands behind a vertical edge, half visible; leans out to shoot | A (limited), B |
| `on` | stands on a flat real surface (bed, sofa seat, table), fully visible | B |
| `under` | sits on visible floor under a table or chair, cut by legs and top | B (stretch) |
| `open` | on visible floor with nothing real in front of it | B |

Never: a pose whose hidden part is not completely covered by the real object; a pose inside the
silhouette of a surface seen from above (the "monster inside the bed" bug).

## 4. Health, death, loot

| Rule | Key | Value |
|---|---|---|
| Max health | from level, §5 | 4 at level 1 |
| Monster ball hit | — | 1 |
| Hit by a player | `ceil(maxHp / 2)` — two player hits always kill a full-health player, at any level | `pvpDamage` in `js/game/progression.js` |
| Healing | `regenMs` | +1 per 30 s without damage |
| Dead time | `deadMs` | 30 s: cannot shoot, cannot be hit, cannot cast |
| Points stolen on death | `stealPoints` | up to 5, never below 0 |
| Loot bag visible to players within | `lootRadiusMeters` | 200 m, for 6 h |
| Grace after coming back | — | monsters hold fire 4 s |

XP is never lost on death.

## 5. Levels (WP5)

"Maple-style": the first levels come fast, later ones are slow. XP needed to go from level L to L+1:

`xpToNext(L) = step × round(base × L^exponent / step)`  (keys **(new)**: `xp.base` 15, `xp.exponent` 1.7, `xp.step` 5, `xp.maxLevel` 30)

| Level | XP to next | Total XP to reach | Max health | Max mana |
|---|---|---|---|---|
| 1 | 15 | 0 | 4 | 0 |
| 2 | 50 | 15 | 4 | 10 |
| 3 | 95 | 65 | 5 | 12 |
| 4 | 160 | 160 | 5 | 14 |
| 5 | 230 | 320 | 6 | 16 |
| 6 | 315 | 550 | 6 | 18 |
| 7 | 410 | 865 | 7 | 20 |
| 8 | 515 | 1,275 | 7 | 22 |
| 9 | 630 | 1,790 | 8 | 24 |
| 10 | 750 | 2,420 | 8 | 26 |
| 15 | 1,500 | 7,585 | 10 | 36 |
| 20 | 2,445 | 16,890 | 10 | 40 |
| 30 (cap) | — | 51,670 | 10 | 40 |

- `maxHp(L) = min(10, 4 + floor((L − 1) / 2))`  (keys **(new)** `hp.base` 4, `hp.everyLevels` 2, `hp.max` 10)
- `maxMana(L) = 0 for L = 1, else min(40, 10 + 2 × (L − 2))`
- Expected pace: a first 20-minute session (about 4 monsters, 6 NPCs, a few balls) gives ≈ 70 XP → level 3.
  At that pace (about 200 XP per hour) level 10 takes roughly 12 hours of play without player kills.

XP awards (keys **(new)** `xp.award.*`): monster 10, loot monster 15, NPC 4, player wound 5,
player kill 30, ball shot down 1. Player-kill XP is scaled by level difference
(victim level − my level = d): `× clamp(1 + 0.1 × d, 0.5, 2)`. Killing someone 5 levels
below pays half; 5 levels above pays 1.5×.
At most 3 kills of the same victim per day give XP (`xp.sameVictimPerDay`), so two friends cannot farm each other.

### Why a level-1 player can still beat a level-20 player

- Player-versus-player is always two full hits (damage is half of the victim's own max health).
- Shot accuracy and damage do not depend on level.
- A high level's advantages: more health **against monsters**, and more mana, which means
  the shield (below) more often — but each shield lasts the same 6 s for everyone.
- The underdog is paid more XP for the kill.

## 6. Mana and spells (WP5)

| Rule | Key (new) | Value |
|---|---|---|
| Mana regeneration | `mana.regenMs` | +1 per 5 s, also while the app is closed, up to max |
| Mana on level-up | — | refilled to max |

**Invulnerable ("בלתי פגיע")** — the first spell.

| Property | Key (new) | Value |
|---|---|---|
| Unlock level | `spells.invulnerable.level` | 2 |
| Cost | `.cost` | 10 mana |
| Duration | `.durationMs` | 6,000 |
| Cooldown (from cast) | `.cooldownMs` | 45,000 |
| Effect | — | monster balls burst on the shield; player hits on me do no damage and do not count; I can still shoot |
| Not castable | — | while dead; while another cast is active or cooling down |
| Shown to others | — | my tag shows a shield icon; shooting me gives "מוגן בקסם" and costs the shooter nothing but the shot |

A level-2 player (10 mana) can cast once, then needs 50 s to refill. A level-20 player (40 mana)
can cast four times in a row limited only by the 45 s cooldown. That is the whole advantage.

## 7. Atmosphere (WP4)

| Rule | Key (new) | Value |
|---|---|---|
| Darkness over the camera image | `dark.level`, `dark.burnColor` | 0.8 with colour-burn colour (132, 145, 186): mid-grey 61% darker in the test room (v16: 0.75 / (140, 153, 191) = 50%), white unchanged |
| Already-dark room gets less | `dark.adaptRef`, `dark.adaptMin` | full below 0.35 camera brightness is scaled down, never under 0.4 × |
| Flashlight radius (fraction of screen height), softness, darkness inside | `dark.torchRadius`, `dark.torchSoft`, `dark.torchCenter` | 0.34, 0.5, 0.3 |
| Flashlight follows the aim marker by | `dark.torchFollow` | 0.35 |
| Player can switch darkness off | home screen toggle, stored locally | default on |
| Virtual lamps (tier 2 only) | `dark.lamps` | 1 per ~4 m of scanned room, max 3 |

Perception always uses the unmodified camera frames. Darkness is display only.

**Why colour-burn and not a plain dark layer (owner, 14 Dec):** in his dark-kitchen screenshot what he liked was
the real light: stripes of light that look real and stay put when the phone moves. A plain dark layer dims them
with everything else. Colour-burn (`mix-blend-mode`) darkens dark and middle tones strongly and leaves bright ones
almost untouched, so real lamps and light stripes stay bright and in place. It is still a layer above the video
(no filter on the video, no repainted camera pixels).
