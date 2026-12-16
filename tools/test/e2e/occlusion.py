#!/usr/bin/env python3
"""WP1/WP2 (v20): a synthetic chair is fed to the scene model; a monster must appear WHOLE beside it (not cut, not
inside it), and nothing may be repainted. SETUP is shared by the other browser tests. Run from the repo root."""
import asyncio, base64, io, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, OUT, PORT, serve, fake_camera, chrome  # noqa: E402

SETUP = """async () => {
  const R = await import('/tools/test/unit/_room.mjs');
  const ft = window.__ft, w = ft.world;
  ft.config.monsterAwayChance = 0;   // these tests need the monster in view (out-of-view ones are checked separately)
  for (const m of [...w.monsters]) w._remove(m);  // one may already be waiting out of view
  const view = w.view();
  const sofa = R.box({ x: -0.25, dist: 3.0, w: 0.6, h: 0.9, d: 0.5 });   // a chair, a little left of the centre
  const s = R.silhouette(view, [sofa], 'chair', 0.85);
  for (let i = 0; i < 3; i++) ft.sceneModel.ingest({ furniture: [s] }, view, performance.now());
  // keep "seeing" the sofa, like the detector would on a real one
  setInterval(() => ft.sceneModel.ingest({ furniture: [s] }, view, performance.now()), 500);
  window.__sofa = s;
  return s ? s.box : null;
}"""

PIXELS = """() => {
  const ft = window.__ft, w = ft.world, s = window.__sofa;
  const m = w.monsters[0];
  if (!m) return { error: 'no monster', refusal: ft.sceneModel.lastRefusal };
  m.nextTeleport = 1e15; m.nextShot = 1e15;
  w.render(performance.now(), document.getElementById('game-video'), []);
  const c = w.renderer.domElement;
  const tmp = document.createElement('canvas'); tmp.width = c.width; tmp.height = c.height;
  tmp.getContext('2d').drawImage(c, 0, 0);
  const g = tmp.getContext('2d'), k = c.width / innerWidth;
  const view = w.view();
  const alphaAt = (x, y) => g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data[3];
  // sample the monster's screen rectangle: how much of it falls on the chair's silhouette, how much is drawn
  const p0 = view.project(m.group.position), p1 = view.project(m.group.position.clone().setY(m.spec.topY));
  let inSofa = 0, inSofaDrawn = 0, above = 0, aboveDrawn = 0;
  for (let y = p1.y; y <= p0.y; y += 3) for (let x = p0.x - 20; x <= p0.x + 20; x += 3) {
    const gx = Math.floor((x - s.box.x) / s.box.w * s.mask.gw), gy = Math.floor((y - s.box.y) / s.box.h * s.mask.gh);
    const inside = gx >= 1 && gy >= 1 && gx < s.mask.gw - 1 && gy < s.mask.gh - 1 &&
      s.mask.data[gy * s.mask.gw + gx] > 128 && s.mask.data[(gy - 1) * s.mask.gw + gx] > 128 && s.mask.data[(gy + 1) * s.mask.gw + gx] > 128;
    const a = alphaAt(x, y);
    if (inside) { inSofa++; if (a > 20) inSofaDrawn++; }
    else { above++; if (a > 20) aboveDrawn++; }
  }
  return { pose: m.spot.pose, dist: m.spot.dist, inSofa, inSofaDrawn, above, aboveDrawn, occludeCanvas: !!document.getElementById('occlude-canvas') };
}"""


async def main():
    from playwright.async_api import async_playwright
    httpd, cam = serve(), fake_camera()
    problems = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome(), args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                    f"--use-file-for-fake-video-capture={cam}", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, permissions=["camera", "geolocation"], geolocation={"latitude": 32, "longitude": 34.8})
        page = await ctx.new_page()
        page.on("pageerror", lambda e: problems.append("pageerror: " + str(e)))
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        await page.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        await page.goto(f"http://127.0.0.1:{PORT}/tools/test/seed.html"); await page.wait_for_function("window.DONE")
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1&debug=1")
        await page.evaluate("""() => { DeviceOrientationEvent.requestPermission = async () => 'granted';
          setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 80, gamma: 0 })), 40); }""")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        await page.click("#btn-play")
        await page.wait_for_function("window.__ft.world.oriented && window.__ft.world.view()", timeout=60000)
        await page.wait_for_timeout(1500)
        box = await page.evaluate(SETUP)
        print("sofa box on screen:", box)
        await page.wait_for_function("window.__ft.world.monsters.length > 0", timeout=20000)
        await page.wait_for_timeout(800)
        r = await page.evaluate(PIXELS)
        print("result:", r)
        await page.evaluate("document.getElementById('debug-panel')?.remove()")
        await page.screenshot(path=str(OUT / "occlusion.png"))
        visible = await page.evaluate("window.__ft.world.monsters[0]?.group.visible")
        if not visible: problems.append("monster hidden although its sofa is still seen")
        if r.get("error"): problems.append(r["error"] + " " + str(r.get("refusal")))
        else:
            if r["pose"] != "beside": problems.append(f"pose {r['pose']} (want beside)")
            total = r["inSofa"] + r["above"]
            if r["inSofa"] > 0.05 * total: problems.append(f"monster overlaps the chair: {r['inSofa']}/{total}")
            if r["above"] < 20 or r["aboveDrawn"] / r["above"] < 0.35: problems.append(f"monster not drawn whole: {r['aboveDrawn']}/{r['above']}")
            if r["occludeCanvas"]: problems.append("old repaint canvas still exists")
        # v26: a monster can start out of view, somewhere around the player
        away = await page.evaluate("""async () => { const ft = window.__ft, w = ft.world;
            for (const m of [...w.monsters]) w._remove(m);
            ft.config.monsterAwayChance = 1;
            const ok = w.spawnMonster(false, null); const m = w.monsters[w.monsters.length - 1];
            await new Promise(r => setTimeout(r, 1500));   // its position is set on the next frames
            return { ok, pose: m && m.spot && m.spot.pose, onScreen: m && w.isOnScreen(m), bearingDeg: m && Math.abs(w.bearingOf(m)) * 180 / Math.PI,
                     dist: m && m.spot && m.spot.dist }; }""")
        print("out of view:", away)
        if not away["ok"] or away["pose"] != "away" or away["onScreen"] or away["bearingDeg"] < 60 or not 1.7 <= away["dist"] <= 3.6:
            problems.append(f"out-of-view monster wrong: {away}")
        await b.close()
    httpd.shutdown()
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
