# FaceTag (repo: Hunting_Game) — instructions for any coding agent

You are working on **FaceTag**, an AR "face tag" shooting game that runs as a static web app in
iPhone Safari. The owner is not a programmer. He speaks Hebrew: **reply to him in Hebrew**, keep
code, comments and docs in English, keep UI text in Hebrew.

## Read before you change anything

1. `docs/README.md` — index, reading order, status of every work package.
2. `docs/02-architecture.md` — how the code is built and the rules it must keep.
3. The work package you were asked to do, in `docs/wp/`. Do one work package at a time.
4. `docs/03-game-design.md` — every gameplay number. If a work package and this file disagree, this file wins.

Do not start a work package whose "Depends on" list is not marked done in `docs/README.md`.

## Hard rules

- **No build step.** Plain ES modules served as static files by GitHub Pages from `main`. Do not add
  bundlers, TypeScript, frameworks or a `package.json` for the app itself (dev tools under `tools/` may have one).
- **Everything pushed to `main` is live for real players within two minutes.** Push only when the
  checks in `docs/04-engineering.md` §4 pass. If you cannot run a check, say so in your report; never claim it passed.
- **Never repaint camera pixels.** The camera `<video>` is the only thing that shows the real world.
  Virtual layers are drawn above it and are cut (made transparent) where the real world is in front.
- **If the game is not sure, it places nothing.** A missing monster is acceptable. A monster cut in
  mid-air, floating, or inside furniture is a bug.
- **All tuning numbers live in `js/config.js`** with a comment. No magic numbers in logic.
- **Heavy work never runs on the main thread** (models run in Web Workers). The render loop must stay smooth.
- **Do not weaken `firestore.rules`.** Rule changes deploy automatically when the file changes on `main`
  (`.github/workflows/deploy-rules.yml`). A wrong rule locks every player out: test the rule change and state what you tested.
- **Never commit photos or videos of real people**, the owner's home, phone numbers, or keys. The repo is public.
  Test media with real people stays outside git (see `docs/04-engineering.md` §3).
- **Do not delete or migrate player data in Firestore** without the owner's explicit yes in chat.
- A release that players can notice bumps the version in **three places**: the label in `index.html`
  (`FaceTag · גרסה N`), `CACHE` in `sw.js` (only when files under `models/` or `vendor/` changed), and a
  "what's new" section at the top of the version list in `README.md` (Hebrew).

## When you finish a task

Report to the owner, in Hebrew, in this order: what changed for the player; what you tested and how
(real device / simulation / not tested); what he should look at on his iPhone; anything he must do.
Then update the status table in `docs/README.md`.

## Things that will bite you

- iPhone only gives motion/orientation permission from inside a tap handler (`startGame` in `js/app.js`).
- The page has **rotation only** (gyro, 3 degrees of freedom). It does not know when the player walks.
  Anything anchored in the world is anchored by *direction from the player*, not by position in the room.
- Canvas sizes: CSS pixels × `devicePixelRatio`. A canvas sized in CSS pixels looks blurry on iPhone (×3).
- `sw.js` caches `models/` and `vendor/` forever under the `CACHE` name. Changed model, same file name,
  same cache name = players keep the old file.
- GitHub Pages serves this repo without Jekyll (`.nojekyll`). Keep that file.
- The sandbox usually cannot reach `huggingface.co`. If a work package needs a model file from there
  and the download is refused, stop and ask the owner (he can allow the host or upload the file).
