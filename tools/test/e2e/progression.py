#!/usr/bin/env python3
"""WP5: XP, level-up, mana, the Invulnerable shield, XP saved and surviving a reload. Run from repo root."""
import asyncio, base64, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, OUT, PORT, serve, fake_camera, chrome  # noqa: E402
from occlusion import SETUP  # noqa: E402


async def main():
    from playwright.async_api import async_playwright
    httpd, cam = serve(), fake_camera()
    problems = []
    check = lambda ok, msg: ok or problems.append(msg)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome(), args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                    f"--use-file-for-fake-video-capture={cam}", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await b.new_context(service_workers="block", viewport={"width": 390, "height": 844}, device_scale_factor=2, permissions=["camera", "geolocation"], geolocation={"latitude": 32, "longitude": 34.8})
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text[:200]))
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        await page.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        await page.goto(f"http://127.0.0.1:{PORT}/tools/test/seed.html"); await page.wait_for_function("window.DONE")
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1")
        await page.evaluate("""() => { DeviceOrientationEvent.requestPermission = async () => 'granted';
          setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 80, gamma: 0 })), 40); }""")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        check(await page.inner_text("#home-level") == "רמה 1", "home does not show level 1")
        await page.click("#btn-play")
        await page.wait_for_function("window.__ft.world.oriented && window.__ft.world.view()", timeout=60000)
        await page.wait_for_timeout(1500)
        await page.evaluate(SETUP)
        await page.wait_for_function("window.__ft.world.monsters.length > 0", timeout=20000)
        js = lambda e: page.evaluate(e)
        check(await js("document.getElementById('btn-spell').className.includes('locked')"), "spell button not locked at level 1")
        check(await js("document.getElementById('hud-mana').hidden"), "mana bar shown at level 1")
        check(await js("document.querySelectorAll('#hud-health span').length") == 4, "level 1 health is not 4")

        # kill the monster: +10 XP, still level 1
        await js("""() => { const w = window.__ft.world, m = w.monsters[0]; m.hp = 1; window.__ft.resolveShot({ type: 'monster', monster: m, x: 200, y: 400 }, { damage: 1 }); }""")
        await page.wait_for_timeout(300)
        xp = await js("window.__ft.prog.xp")
        print("XP after a monster:", xp)
        check(xp == 10, f"monster gave {xp} XP, expected 10")
        # an NPC-sized gain → level 2: banner, mana, spell ready
        await js("window.__ft.gainXp(5, 200, 400)")
        await page.wait_for_timeout(1300)
        banner = await page.inner_text("#game-banner")
        print("banner:", banner)
        check("עלית לרמה 2" in banner and "בלתי פגיע" in banner, f"level-up banner wrong: {banner!r}")
        check(not await js("document.getElementById('hud-mana').hidden"), "mana bar hidden at level 2")
        check(await js("document.getElementById('btn-spell').className.includes('ready')"), "spell not ready after level-up (mana refilled)")
        url = await js("document.getElementById('game-canvas').toDataURL('image/png')")
        await page.screenshot(path=str(OUT / "progression-levelup.png"))

        # cast the shield: a monster ball does nothing, shieldUntil reaches the database
        mana = await js("() => { window.__ft.castInvulnerable(); return window.__ft.prog.mana.value(); }")
        check(mana == 0, f"cast did not spend the mana ({mana} left)")
        await page.wait_for_timeout(300)
        hp0 = await js("window.__ft.game.hp")
        await js("window.__ft.world.onEvent('playerHit', { pan: 0 })")
        hp1 = await js("window.__ft.game.hp")
        check(hp0 == hp1, f"shield did not stop a monster ball ({hp0} → {hp1})")
        shield_db = await js("JSON.parse(localStorage.stubdb).players.p_test.shieldUntil || 0")
        check(shield_db > await js("Date.now()"), "shieldUntil not written")
        check(await js("document.getElementById('shield-layer').classList.contains('on')"), "shield glow not shown")
        await page.screenshot(path=str(OUT / "progression-shield.png"))
        await js("window.__ft.castInvulnerable()")  # active → refused
        # after the shield, a ball hurts again
        await page.wait_for_timeout(6300)
        await js("window.__ft.world.onEvent('playerHit', { pan: 0 })")
        check(await js("window.__ft.game.hp") == hp0 - 1, "after the shield a ball did not hurt")

        # another player with a shield up: "מוגן בקסם", nothing recorded
        res = await js("""() => { const g = window.__ft.game; g.candidates.push({ id: 'p_other', name: 'דני', level: 5, shieldUntil: Date.now() + 5000, downUntil: 0 });
            const hits = Object.keys(JSON.parse(localStorage.stubdb).hits).length;
            window.__ft.resolveShot({ type: 'player', track: { playerId: 'p_other', name: 'דני' }, x: 200, y: 400 }, { damage: 1 });
            return [document.getElementById('game-feedback').textContent, Object.keys(JSON.parse(localStorage.stubdb).hits).length - hits]; }""")
        print("shooting a shielded player:", res)
        check(res[0] == "דני מוגן בקסם" and res[1] == 0, f"shielded player was hit: {res}")

        # level 3 → 5 health segments; save; reload keeps the XP
        await js("window.__ft.gainXp(50, 200, 400)")
        await page.wait_for_timeout(300)
        check(await js("document.querySelectorAll('#hud-health span').length") == 5, "level 3 health is not 5")
        await js("window.__ft.saveProgressNow()")
        await page.wait_for_timeout(300)
        db = await js("JSON.parse(localStorage.stubdb).players.p_test")
        print("saved:", db.get("xp"), "level", db.get("level"))
        check(db.get("xp") == 65 and db.get("level") == 3, "XP not saved")
        await page.click("#btn-exit")
        await page.reload()
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        lv = await page.inner_text("#home-level")
        nxt = await page.inner_text("#home-next")
        print("home after reload:", lv, "|", nxt)
        check(lv == "רמה 3", f"level lost after reload: {lv}")
        await page.screenshot(path=str(OUT / "progression-home.png"))
        check(not errors, "errors: " + "; ".join(errors[:3]))
        await b.close()
    httpd.shutdown()
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
