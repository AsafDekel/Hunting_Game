#!/usr/bin/env python3
"""WP3: charge-and-swipe with a mouse (= pointer events). A monster is placed behind a synthetic sofa; the test
aims at it by sliding, checks a shot is fired and damages it, and checks dud / overheat / buttons. Run from repo root."""
import asyncio, base64, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, OUT, PORT, serve, fake_camera, chrome  # noqa: E402
from occlusion import SETUP  # noqa: E402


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
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1")
        await page.evaluate("""() => { DeviceOrientationEvent.requestPermission = async () => 'granted';
          setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 80, gamma: 0 })), 40); }""")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        await page.click("#btn-play")
        await page.wait_for_function("window.__ft.world.oriented && window.__ft.world.view()", timeout=60000)
        await page.wait_for_timeout(1500)
        await page.evaluate(SETUP)
        await page.wait_for_function("window.__ft.world.monsters.length > 0", timeout=20000)
        # a weak hit (0.5) on a 1-hp monster does not kill it; the second one does (checked on a stand-in hp)
        weak = await page.evaluate("""() => { const w = window.__ft.world, m = w.monsters[0]; m.hp = 1;
            const a = w.damage(m, performance.now(), 0.5).killed; const left = m.hp; m.hp = 2; return [a, left]; }""")
        print("weak hit on 1 hp:", weak)
        if weak != [False, 0.5]: problems.append(f"weak damage wrong: {weak}")
        m = await page.evaluate("""() => { const w = window.__ft.world, m = w.monsters[0]; m.hp = 2; m.nextTeleport = 1e15; m.nextShot = 1e15;
            const v = w.view(); const p = v.project(m.group.position.clone().setY(m.spec.topY * 0.85)); return { x: p.x, y: p.y, hp: m.hp }; }""")
        print("monster head on screen:", m)
        # draw a line whose end is on the monster, then let go when the light is at the red dot
        # Pointer events are sent from inside the page: this machine renders slowly, and real mouse moves arrive
        # late and merged, which says nothing about the game. Timing is still real (setTimeout in the page).
        await page.evaluate("""() => { const el = document.getElementById('screen-game');
            window.ptr = (type, x, y) => el.querySelector('#game-canvas').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, clientX: x, clientY: y }));
            window.sleep = ms => new Promise(r => setTimeout(r, ms));
            // this machine draws ~3 frames a second: give time. The moment of letting go is set exactly below, so this
            // test checks the plumbing; the difficulty is covered by unit tests and tools/sim/aim.mjs
            Object.assign(window.__ft.config.shot, { fillFastMs: 8000, fillSlowMs: 8000 }); }""")
        # the line starts where the finger starts to move and ends where it stops: on the monster
        dx, dy = 60, -140
        tx, ty = m["x"], m["y"]
        sx, sy = tx - dx, ty - dy
        # 1 s hold with a trembling finger, then a curved move that stops on the monster
        await page.evaluate(f"""async () => {{ ptr('pointerdown', {sx}, {sy});
            const t0 = performance.now();
            for (let i = 0; performance.now() - t0 < 1000; i++) {{ await sleep(40); ptr('pointermove', {sx} + (i % 2 ? 6 : -6), {sy} + (i % 3) * 4); }}
            window.__held = window.__ft.game.shot.state;
            for (let i = 1; i <= 15; i++) {{ const k = i / 15; ptr('pointermove', {sx} + {dx} * k + Math.sin(k * Math.PI) * 45, {sy} + {dy} * k); }} }}""")
        held = await page.evaluate("window.__held")
        if held != "charging": problems.append(f"a trembling finger ended the charge ({held})")
        await page.wait_for_function("window.__ft.game.shot.state === 'filling'", timeout=10000)
        aim = await page.evaluate("window.__ft.game.shot.view()")
        print("aiming:", aim["state"], "power", round(aim["power"], 2), "marker", aim["aim"])
        if aim["state"] != "filling" or aim["power"] < 0.9: problems.append(f"no full-power aim: {aim}")
        frames = await page.evaluate("""async () => { let n = 0; const f = () => { n++; if (n < 1e6) requestAnimationFrame(f); }; requestAnimationFrame(f);
            await sleep(700); const k = n; n = 1e6; return k; }""")
        print("frames drawn in 0.7 s while aiming:", frames)
        await page.evaluate("async () => { window.__ft.game.shot.fillAt = performance.now() - 5000; await sleep(700); }")
        # the 2D overlay canvas alone (a page screenshot can catch an older frame on this slow machine)
        url = await page.evaluate("document.getElementById('game-canvas').toDataURL('image/png')")
        (OUT / "shooting-aim.png").write_bytes(base64.b64decode(url.split(",", 1)[1]))
        # the other stop mark (v26): the red dot at the start, the light running back to it
        await page.evaluate("() => { localStorage.setItem('facetag:aimMarker', 'start'); window.__ft.game.shot.fillAt = performance.now() - 5000; }")
        await page.wait_for_timeout(700)
        url2 = await page.evaluate("document.getElementById('game-canvas').toDataURL('image/png')")
        (OUT / "shooting-aim-start.png").write_bytes(base64.b64decode(url2.split(",", 1)[1]))
        await page.evaluate("() => { localStorage.removeItem('facetag:aimMarker'); window.__ft.game.shot.fillAt = performance.now() - 5000; }")
        # let go just before the light reaches the red dot (99.9% lit: miss chance 0.25%; the dice are fixed too)
        await page.evaluate(f"""() => {{ window.__ft.game.shot.fillAt = performance.now() - 7992;
            const r = Math.random; Math.random = () => 0.5; try {{ ptr('pointerup', {tx}, {ty}); }} finally {{ Math.random = r; }} }}""")
        await page.wait_for_timeout(120)
        beam = await page.evaluate("document.getElementById('game-canvas').toDataURL('image/png')")
        (OUT / "shooting-laser.png").write_bytes(base64.b64decode(beam.split(",", 1)[1]))
        await page.wait_for_timeout(1400)
        fired = await page.evaluate("window.__ft.game.shotsFired || 0")
        hp = await page.evaluate("window.__ft.world.monsters[0] ? window.__ft.world.monsters[0].hp : 0")
        print("feedback:", await page.evaluate("document.getElementById('game-feedback').textContent"), "monsters:", await page.evaluate("window.__ft.world.monsters.map(m => [m.id, m.hp])"))
        print("shots fired:", fired, "monster hp:", hp, "(was", m["hp"], ")")
        if fired != 1: problems.append(f"expected one shot, got {fired}")
        if not hp < m["hp"]: problems.append(f"aimed shot did not damage the monster (hp {hp})")
        # lifting with most of the line still dark (a sure miss): a wild shot to the screen's edge that hits nothing
        wild = await page.evaluate("""async () => { await sleep(600); ptr('pointerdown', 200, 600); await sleep(1000);
            for (let i = 1; i <= 10; i++) { ptr('pointermove', 200 + i * 8, 600 - i * 8); }
            for (let i = 0; i < 100 && window.__ft.game.shot.state !== 'filling'; i++) await sleep(50);
            const before = window.__ft.game.shot.state; ptr('pointerup', 280, 520);
            const b = window.__ft.game.lasers.list.at(-1); await sleep(900);
            return { before, to: b && b.to, text: document.getElementById('game-feedback').textContent }; }""")
        print("wild shot:", wild)
        t = wild["to"] or {"x": 100, "y": 100}
        if wild["before"] != "filling" or not (min(abs(t["x"]), abs(t["x"] - 390), abs(t["y"]), abs(t["y"] - 844)) < 1): problems.append(f"early lift did not go to the edge: {wild}")
        if await page.evaluate("window.__ft.world.monsters[0] ? window.__ft.world.monsters[0].hp : 0") != hp: problems.append("a wild shot damaged the monster")
        fired = await page.evaluate("window.__ft.game.shotsFired || 0")
        # a 0 ms tap: nothing fired
        await page.evaluate("async () => { await sleep(600); ptr('pointerdown', 200, 600); ptr('pointerup', 200, 600); }")
        if await page.evaluate("window.__ft.game.shotsFired || 0") != fired: problems.append("a quick tap fired a shot")
        # overheat: hold 3 s without moving → cancelled, nothing fired
        st = await page.evaluate("async () => { await sleep(600); ptr('pointerdown', 200, 600); await sleep(2700); window.__beams = window.__ft.game.lasers.list.length; const s = window.__ft.game.shot.state; ptr('pointerup', 200, 600); return s; }")
        if st != "idle": problems.append(f"no overheat after 3 s (state {st})")
        beams = await page.evaluate("window.__beams")
        print("beams after a held-too-long shot:", beams)
        if beams < 4: problems.append(f"misfire did not split into 4 beams ({beams})")
        if await page.evaluate("window.__ft.game.shotsFired || 0") != fired: problems.append("overheat still fired")
        # slide off the bottom = cancel
        await page.evaluate("async () => { await sleep(800); ptr('pointerdown', 200, 600); await sleep(500); ptr('pointermove', 200, 840); ptr('pointerup', 200, 840); }")
        if await page.evaluate("window.__ft.game.shotsFired || 0") != fired: problems.append("sliding off the bottom still fired")
        # pressing a button must not start charging
        st = await page.evaluate("""async () => { await sleep(800); const b = document.getElementById('btn-exit'); const r = b.getBoundingClientRect();
            b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, clientX: r.x + 5, clientY: r.y + 5 }));
            const s = window.__ft.game.shot.state; b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9 })); return s; }""")
        if st != "idle": problems.append("pressing a button started charging")
        # dying works (4 monster balls at level 1) and the death screen shows
        dead = await page.evaluate("""async () => { const w = window.__ft.world; for (let i = 0; i < 6; i++) w.onEvent('playerHit', { pan: 0 });
            await sleep(300); return !document.getElementById('death-overlay').hidden; }""")
        if not dead: problems.append("death screen did not show")
        await b.close()
    httpd.shutdown()
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
