# WP5 — Progression: XP, levels, health, mana, the first spell

**Owner's request:** "Killing an NPC or a monster gives points, and every X points raises the player's
level. The level affects health and mana (which powers spells — to start, make 'Invulnerable',
unlocked at level 2). A Maple-style curve: easy to level at first, hard later. A low level must be able
to cope with a high level, but there must be a drive to level up."

**Depends on:** WP0 (WP3 if already released: damage is fractional). **Release:** one version; includes a rules change.
**Numbers:** `03-game-design.md` §1 (XP column), §4, §5, §6 — authoritative.

## 1. Decisions

- **XP is separate from points.** Points are the leaderboard currency and can be stolen. XP only grows.
  The owner said "every X points": to the player this is the same thing (kill → number goes up → level);
  separating them stops death-theft from de-levelling people and lets us tune rewards without touching the leaderboard.
- **Level is derived** from XP by a pure function. It is also stored on the player document, only so
  other phones can show it.
- **No retroactive XP** for points earned before this release. Everyone starts at level 1.

## 2. Pure modules

`js/game/progression.js`

```js
xpToNext(level, cfg)                  // table in 03-game-design.md §5
levelFor(xp, cfg)                     // → { level, into, need }  (into/need drive the XP bar; need = 0 at max level)
maxHp(level, cfg)                     // min(10, 4 + floor((level-1)/2))
maxMana(level, cfg)                   // 0 at level 1; else min(40, 10 + 2*(level-2))
xpFor(event, ctx, cfg)                // event: "monster"|"lootMonster"|"npc"|"playerWound"|"playerKill"|"orb"
                                      // ctx: { myLevel, victimLevel, damage }  → integer XP (0 allowed)
pvpDamage(victimMaxHp, shotDamage)    // max(1, round(ceil(victimMaxHp/2) * shotDamage))
```

`js/game/spells.js`

```js
class ManaPool { constructor(cfg, pid, storage, now); value(now); max; setMax(max, now); spend(n, now); refill(now) }
   // accrues +1 per cfg.mana.regenMs by wall clock, like MonsterBank; persists in localStorage "facetag:mana:<pid>"
canCast(spellId, state, now, cfg)     // → { ok, reason: "level"|"mana"|"cooldown"|"active"|"dead" }
cast(spellId, state, now, cfg)        // → new state { shieldUntil, cooldownUntil }, spends mana
isShielded(state, now)
```

Config (replace `playerHp`, `playerHitDamage`):

```js
hp:   { base: 4, everyLevels: 2, max: 10 },
xp:   { base: 15, exponent: 1.7, step: 5, maxLevel: 30, sameVictimPerDay: 3,
        award: { monster: 10, lootMonster: 15, npc: 4, playerWound: 5, playerKill: 30, orb: 1 } },
mana: { base: 10, perLevel: 2, max: 40, regenMs: 5000 },
spells: { invulnerable: { level: 2, cost: 10, durationMs: 6000, cooldownMs: 45000 } },
```

## 3. Where XP is earned (`resolveShot` in `app.js`)

| Branch | Award |
|---|---|
| monster killed (no loot) | `monster` |
| loot monster killed and the claim succeeded | `lootMonster` |
| NPC killed (the existing "already killed" guard prevents repeats) | `npc` |
| player wounded | `playerWound × damage` |
| player killed | `playerKill`, scaled by level difference; at most `sameVictimPerDay` kills of the same victim per calendar day give XP (count in localStorage) |
| energy ball shot down | `orb` |

A single function `gainXp(n, x, y)` in the game session: adds to the local total, floats "+N XP" at the hit
point (smaller and bluer than points), checks for level-up, schedules a save.

**Level-up:** fanfare (new `levelUp` sound in `js/sound.js`), `say("Level up")`, a banner
"עלית לרמה N!" with what changed (+חיים, +מאנה, or "קסם חדש: בלתי פגיע" at level 2), health and mana refilled.

## 4. Storage

- Player document: `xp` (integer), `level` (integer), `shieldUntil` (ms, 0 when none).
- The vendored Firebase bundle exports no `increment`; each player's phone is the only writer of its own XP,
  so write the absolute value: `setDoc(players/pid, { xp, level }, { merge: true })`, at most once per 10 s
  and when leaving the game. At game start use `max(local, server)` (a second device may have played).
- Local: `facetag:xp:<pid>` (so a failed write is retried next time), `facetag:mana:<pid>`, `facetag:spell:<pid>`.

### Rules change (`firestore.rules`)

Add inside `match /players/{pid}` and AND it into the **owner** branch of `allow update` (not the recovery branch,
which may only touch `authUid`/`reclaimedAt`), and require `xp` absent or 0 on `create`:

```
function xpOk() {
  let before = resource.data.get('xp', 0);
  let after = request.resource.data.get('xp', 0);
  return after >= before && after - before <= 500
      && request.resource.data.get('level', 1) >= 1 && request.resource.data.get('level', 1) <= 30;
}
```

This only bounds cheating (XP cannot drop, cannot jump more than 500 per write); real validation needs a server.
The rules file deploys automatically on push. A syntax error fails the deploy and leaves the old rules in
place — check the Action result. A logic error could block profile saves: after release, the owner's
check below is mandatory, and be ready to revert the rules commit.

## 5. Health and mana in play

- `game.hp` max is `maxHp(level)`. `renderHealth()` draws that many segments (make segments narrower above 6).
- Player hit on me (`onHit`): damage = `pvpDamage(myMaxHp, hit.damage ?? 1)`.
- Mana bar (blue) under the health bar; hidden at level 1.
- Dead: no casting; mana keeps regenerating.

## 6. Invulnerable

- **Button:** round, bottom-left, shield icon. States: locked (level 1: lock icon and "רמה 2"), ready,
  not enough mana (grey, shows missing mana), active (ring counting down 6 s), cooling down (sweep, seconds).
- **Cast:** `cast()` → set local state; write `shieldUntil` to my player document at once; sound + a hexagon
  shimmer around the screen edge for the duration.
- **Monsters:** in the `playerHit` world event, if shielded → no damage, the ball bursts with a shield "ping".
- **Players — seeing my shield quickly:** today nearby players are re-read every 20 s (`refreshCandidates`),
  too slow for a 6 s shield. Add `fb.listenPlayers(cb)` (`onSnapshot` on the `players` collection) and rebuild
  the candidate list on change (debounce 500 ms); keep the 20 s timer only as a fallback. This also makes
  `downUntil` (dead players) accurate. Scale note: listening to the whole collection is fine for dozens of
  players; beyond a few hundred, add a geographic bucket field and query by it.
- **Shooter side:** in `resolveShot`, a player whose `shieldUntil > now` → "מוגן בקסם", protected sound,
  nothing recorded. The tag shows a shield icon; `shootable()` returns false (marker turns red).
- **Victim side (safety net):** in `onHit`, a hit whose `at` falls inside my shield window is ignored.
- **Known limit:** phones' clocks can differ by a second or two, so the edges of the 6 s window are fuzzy. Accepted for now.

## 7. Showing levels (the "drive")

- HUD: "Lv N" next to the points, thin XP bar beneath.
- Tags over players: "דני · Lv 5".
- Home screen: level, XP bar, "עוד X XP לרמה הבאה", and the next unlock.
- Scoreboard: a level column.

## 8. Tests

Unit: `xpToNext` for levels 1–10, 15, 20 equals the table; total XP to reach 30 is 51,670; `levelFor` at
exact boundaries (14 → level 1, 15 → level 2); `maxHp`/`maxMana` rows of the table; `xpFor("playerKill")`
with level difference −10, −5, 0, +5, +20 → ×0.5, ×0.5, ×1, ×1.5, ×2; `pvpDamage(4,1)=2`, `(4,0.5)=1`,
`(7,1)=4`, `(10,1)=5`; ManaPool accrues while "closed" and caps at max; `canCast` returns each reason.

Simulation: kill a monster via `__ft.resolveShot` → "+10 XP", after the second → level-2 banner, mana bar
and spell button appear; cast → a monster ball that reaches the player does no damage; `shieldUntil` is in
the stub database; a second browser context as another player sees the shield icon and gets "מוגן בקסם";
XP survives a reload; health shows 5 segments at level 3 (set XP through the stub).

## 9. Acceptance

- [ ] Tests pass; screenshots of HUD, level-up banner, shield reviewed.
- [ ] Rules deploy Action succeeded.
- [ ] Owner check right after release: kill a monster, see XP; reload the page — XP is still there
      (proves the rules accept the write). Reach level 2, cast the shield in front of a shooting monster.

## Out of scope

More spells (the module must make adding one a matter of a config entry plus an effect function).
Server-side validation. Seasons, daily quests, cosmetics — candidates for a later package once this loop is felt.

## As built (version 15)

- `js/game/progression.js` (`xpToNext`, `xpToReach`, `levelFor`, `maxHp`, `maxMana`, `xpFor`, `pvpDamage`, `unlocksAt`) and
  `js/game/spells.js` (`ManaPool`, `canCast`, `cast`, `isActive`). Spell state is `{ [id]: { activeUntil, cooldownUntil } }`
  in `facetag:spell:<pid>`. Config blocks `hp`, `xp` (plus `saveEveryMs`), `mana`, `spells`, `playersDebounceMs`.
- `app.js` section "levels, XP, mana, the Invulnerable spell": `loadProgress`, `gainXp`, `levelUp`, `saveProgressSoon/Now`
  (writes at most +500 over the last saved value, then continues), `killXpAllowed` (per-day count in
  `facetag:killxp:<pid>:<date>`), `castInvulnerable`, `renderProgress` (every second), `renderHomeLevel`.
- A loot monster gives `lootMonster` XP when this phone's claim succeeded, otherwise `monster`.
- `fb.saveProgress`, `fb.setShieldUntil`, `fb.listenPlayers` (debounced into `refreshCandidates(list)`; the 20 s timer stays as fallback).
- Rules: `xpOk()` inside `match /players/{pid}`, ANDed into the owner branch; create requires no XP.
  **Rules are now tested before deploy:** `tools/rules-test/` (emulator, `@firebase/rules-unit-testing`) runs in
  `.github/workflows/rules-test.yml`, and `deploy-rules.yml` deploys only if it passes. The sandbox cannot download the
  emulator; push a branch to run it.
- Tests: `tools/test/unit/progression.test.mjs` (7 tests: table, boundaries, health/mana rows, awards and level scaling,
  pvp damage, mana pool across "closed" time, every `canCast` reason); `tools/test/e2e/progression.py` (monster XP,
  level-2 banner, mana bar and spell button, cast blocks a monster ball and writes `shieldUntil`, after 6 s balls hurt again,
  a shielded other player gives "מוגן בקסם" with nothing recorded, level 3 shows 5 health segments, XP saved and shown after reload).
- Not done: the two-phone test of a shield (the stub database is per page); the owner's check on his iPhone (§9).
