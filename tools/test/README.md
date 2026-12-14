# Tests

Starting material for WP0 (`docs/wp/WP0-foundations.md`). What exists and was run on 2026-12-14:

| File | What it is |
|---|---|
| `firebase-stub.js` | Stand-in for `vendor/firebase.bundle.js`: same exported names, data in `localStorage["stubdb"]`, signed-in user in `localStorage["stubuid"]`. Supports what `js/firebase.js` uses today (get/set/update/add, `where ==`, a simple `onSnapshot`). Extend it when the app starts using more. |
| `seed.html` | Creates one registered player so a test lands on the home screen without the face-capture flow. |
| `e2e/smoke.py` | Serves the repo, routes the stub in, fake camera (ffmpeg test pattern) and fake gyro, starts a game, checks the health bar, saves `out/smoke-game.png`. |

Run from the repo root:

```
pip install playwright        # once; and Chrome/Chromium must be installed (or: python3 -m playwright install chromium)
python3 tools/test/e2e/smoke.py
```

Loading the models without a GPU takes up to a few minutes; the script waits on conditions, not on fixed times.

To be added by WP0: `unit/` (node --test), the `?test=1` hooks (`window.__ft`, config override,
`injectScene`), the synthetic room under `media/`. `out/` and `private/` are git-ignored;
`private/` is for media showing real people or homes and must never be committed.
