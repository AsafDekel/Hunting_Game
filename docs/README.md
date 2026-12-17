# FaceTag — the instruction book

Written 2026-12-14 against code version 11 (commit `cf92933`). This book is the plan the owner
approved the direction of; the work packages are what an implementing agent executes.

## Reading order

| File | What it answers |
|---|---|
| `01-product.md` | What the game is, who it is for, what must be true for it to succeed, known risks |
| `02-architecture.md` | The code as it is today, the target structure, the rules every change must keep |
| `03-game-design.md` | Rules and every number: combat, shooting, monsters, levels, mana, spells |
| `04-engineering.md` | How to work in this repo: testing, releasing, debugging on a phone you cannot see |
| `wp/WP0…WP5` | Work packages: goal, design, steps, acceptance tests |
| `OWNER-SUMMARY-he.md` | Hebrew summary for the owner: decisions taken and what is needed from him |

## Work packages and status

Update the Status column when you finish (and only then). Allowed values: `not started`,
`in progress`, `done (version N)`, `blocked: <reason>`.

| WP | Title | Owner request (2026-12-14) | Depends on | Status |
|---|---|---|---|---|
| WP0 | Foundations: tests in the repo, device probe, debug overlay, clean-up | (enables the rest) | — | done (version 12). Deviation: no rendered synthetic room (0.3); WP1/WP2 tests build synthetic masks in code instead. Depth model added early. |
| WP1 | Occlusion without repainting the camera image | 1: the bed looked "virtual and pixelated" | WP0 | done (version 13) |
| WP2 | Scene understanding and placement: place only where there is really room | 2 and 4: monster "inside" the bed; props in wrong places | WP0, WP1 | tier A done + B1 (scans) (version 13); B3 open floor/crate built in v13 and removed in v19 (owner: virtual props looked bad). Not done: B2 depth mesh as occluder, B3 over/side spots *from* depth edges, `on` pose. See "As built" in WP2. |
| WP3 | Shooting: charge and swipe | 3: replace the hand gesture | WP0 | done v14; aiming reworked in v18–v26; v28: no accuracy part, shot lands where the finger stops |
| WP4 | Atmosphere: dark world, flashlight, light pools | 5: darker screen, lights | WP0 (light pools need WP2 tier B) | tier 1 done v16; tier 2 not started |
| WP5 | Progression: XP, levels, health, mana, first spell | 6: levels and "Invulnerable" | WP0 | done v15 |

Recommended order: **WP0 → WP1 → WP2 tier A → WP3 → WP5 → WP4 tier 1 → WP2 tier B → WP4 tier 2.**
WP1 and WP2 tier A fix what the owner called critical (realism of hiding). WP2 tier B is the largest
technical risk and is gated on numbers measured on the owner's iPhone (WP0 probe page).

## Decisions already taken (do not reopen without the owner)

1. Platform stays a static web app for now (owner has no Mac / paid Apple account). The design keeps
   game logic separate from sensing so a native iOS port can reuse it (`01-product.md` §5).
2. Real-world occlusion is done by cutting the virtual layer, never by redrawing camera pixels (WP1).
3. Shooting is "charge and swipe", phone held normally (owner's option A). The "pizza tray" idea
   (option B) is parked; reasons in WP3 §8.
4. Hand-gesture shooting and the timing bar are removed (WP3). The Doom-style pistol stays as the weapon view.
5. XP is separate from points: points can be stolen, XP never goes down (WP5).
6. Uncertain placement means no placement (WP2).

## Glossary

- **Player**: registered person (phone number + face signature). **NPC**: any unregistered person the camera sees.
- **Track**: one person followed across frames by `PersonTracker`.
- **Anchor**: a real object remembered by its direction from the player.
- **Matte**: a shape that hides virtual things behind a real object (WP1).
- **Scan**: one depth estimate of the view, calibrated to meters (WP2 tier B).
- **Spot**: a validated place where a virtual thing may stand (WP2).
- **Tier A / B**: the version of a feature that needs no depth model / that needs it.
