# 1. Product

## 1. One sentence

A real-world tag game: your phone camera turns the people and the room around you into a shooter —
registered friends are high-value targets, strangers are low-value NPCs, and monsters hide behind
your real furniture and shoot back.

## 2. Core loop (what a session is)

1. Open the page, quick face check, tap **play**. Target: first monster visible within 20 s, first kill within 60 s.
2. Scan the room with the phone. Monsters hide behind real things; people get a small tag.
3. Shoot (charge and swipe). Monsters fire slow energy balls that can be shot down.
4. Earn points (leaderboard, can be stolen) and XP (levels, never lost).
5. Die → 30 s out, some points are taken; the thief (player or monster) can be hunted to get them back.
6. Come back later: a new monster is waiting, your mana is full, a friend is nearby.

## 3. Pillars — use these to decide between two designs

1. **Believable in the room.** A virtual thing either sits convincingly in the real scene or is not shown.
   This beats quantity: one monster that really peeks from behind the sofa is worth more than five floating ones.
2. **Fair when wrong.** Recognition will make mistakes. A mistake must cost little: never give 25 points
   on a doubtful identity, never kill the player himself (mirror), never count a face on a TV.
3. **Playable in ten seconds, with one hand, while standing among people.** No tutorials longer than one line.
4. **Low level can beat high level.** Levels give comfort (more health against monsters, more mana), not dominance over players.
5. **The phone stays cool enough to play 15 minutes.** A feature that halves the frame rate is not finished.

## 4. What must be true for the game to succeed

| Condition | How we know | Today (v11) |
|---|---|---|
| Identity is trusted | A registered player is identified in ≤ 3 s at 1–3 m in normal light; wrong-person rate ≈ 0 in family tests | ArcFace separation measured (same 0.51–0.89, different ≤ 0.16); field data still thin |
| The world looks placed, not pasted | Owner's eye test on his own rooms; acceptance tests in WP1/WP2 | **Failing** — this is the top priority |
| Shooting feels like a skill | Hit rate of a new player 40–70%; improves with practice | Timing bar works but is not tied to aiming; replaced in WP3 |
| There is always something to do | Time with no target on screen and nothing to scan for < 30% of a session | One monster per 5 min + NPCs; thin when alone → WP5 adds goals |
| Reason to come back | Level, mana, loot bags, leaderboard | Leaderboard and loot only |
| Runs on the phones friends have | iPhone 12 and newer, Safari and Chrome on iOS | Tested on one iPhone only |
| People around are comfortable | See §6 | Open risk |

## 5. Platform strategy

- **Now: static web app.** Free to host, installs by link, works on the owner's setup. Limits that no
  amount of web code removes on iPhone: no AR session (no plane detection, no LiDAR depth, no
  position tracking — Safari on iOS does not offer WebXR AR as of this writing; verify with the WP0 probe),
  rotation-only tracking, models must be small.
- **Later: native iOS (ARKit).** ARKit gives real floor/wall planes, per-pixel depth, people
  occlusion and position tracking, which replace most of WP2's estimation with measurements.
  Needs a Mac and an Apple developer account.
- **Therefore:** keep the layers of `02-architecture.md` §2 clean. Perception and the scene model
  are the parts a native port replaces; game rules, progression, data model and UI flow are kept.

## 6. Risks the owner should know about

1. **Pointing a camera at strangers.** NPC tagging films people who did not agree. The app stores
   nothing about NPCs (no image, no face signature leaves the phone) — keep it that way, and say so
   in the app before public release. In some places filming people, especially children, without
   consent is a legal problem. A public release needs legal advice.
2. **Face signatures are biometric data.** Today every signed-in player can read every player's
   signature and location from Firestore. Fine for family tests, not for strangers. Before a public
   release: explicit consent screen, delete-my-data button, and signatures readable only by nearby players.
3. **Account takeover.** A phone number is an identifier, not proof. Recovery is a face check done
   on the client, which a programmer can bypass. Before public release: SMS code (Firebase Phone Auth).
4. **Cheating.** All scoring is decided on the client. Acceptable among friends. A public
   leaderboard needs server-side validation (Cloud Functions, needs the paid Firebase plan).
5. **Licences.** YOLOv8 weights (Ultralytics) are AGPL-3.0; the InsightFace ArcFace weights are
   for non-commercial use. Both must be replaced or licensed before any commercial release.
   Depth Anything V2 **Small** is Apache-2.0 (the Base/Large versions are not free for commercial use).
6. **Walking while looking at a phone.** Add a one-line safety notice at first play; never reward running.
