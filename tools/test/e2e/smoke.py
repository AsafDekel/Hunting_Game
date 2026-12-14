#!/usr/bin/env python3
"""Smoke test: the real page, a Firebase stub, a fake camera and a fake gyro. Starts a game and checks the HUD.

Run from the repo root:  python3 tools/test/e2e/smoke.py
Needs: Python 3, `pip install playwright`, Chrome or Chromium (set CHROME=/path if not found), ffmpeg.
"""
import asyncio, functools, http.server, os, pathlib, shutil, subprocess, sys, threading

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / "tools/test/out"
PORT = 8791


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    handler = functools.partial(Quiet, directory=str(ROOT))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def fake_camera():
    """A plain synthetic picture as the camera (no people, nothing private)."""
    OUT.mkdir(parents=True, exist_ok=True)
    y4m = OUT / "camera.y4m"
    if not y4m.exists():
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=10",
                        "-t", "3", "-pix_fmt", "yuv420p", str(y4m)], check=True)
    return y4m


def chrome():
    for c in [os.environ.get("CHROME"), "/usr/bin/google-chrome", shutil.which("chromium"), shutil.which("chromium-browser")]:
        if c and os.path.exists(c):
            return c
    return None  # let Playwright use its own Chromium


async def main():
    from playwright.async_api import async_playwright
    httpd, cam = serve(), fake_camera()
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=chrome(), args=[
            "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-video-capture={cam}", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                        permissions=["geolocation", "camera"], geolocation={"latitude": 32.08, "longitude": 34.78})
        page = await ctx.new_page()
        page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        # The stub replaces the real Firebase bundle: nothing in this test touches the live database.
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        await page.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        base = f"http://127.0.0.1:{PORT}"
        await page.goto(f"{base}/tools/test/seed.html")
        await page.wait_for_function("window.DONE")
        await page.goto(f"{base}/index.html?test=1")
        # iPhone-style motion permission + a steady phone, looking slightly down
        await page.evaluate("""() => {
          DeviceOrientationEvent.requestPermission = async () => "granted";
          if (typeof DeviceMotionEvent !== "undefined") DeviceMotionEvent.requestPermission = async () => "granted";
          setInterval(() => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta: 82, gamma: 0 })), 40);
        }""")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)  # models load slowly without a GPU
        await page.click("#btn-play")
        await page.wait_for_selector("#screen-game:not([hidden])", timeout=60000)
        await page.wait_for_function("document.querySelectorAll('#hud-health span.on').length > 0", timeout=60000)
        hp = await page.evaluate("document.querySelectorAll('#hud-health span.on').length")
        hooks = await page.evaluate("!!(window.__ft && window.__ft.game && window.__ft.world)")
        label = await page.evaluate("document.getElementById('version-label').textContent")
        if not hooks: errors.append("test hooks missing")
        if "גרסה" not in label: errors.append("version label missing: " + label)
        await page.wait_for_timeout(3000)
        await page.screenshot(path=str(OUT / "smoke-game.png"))
        await browser.close()
    httpd.shutdown()
    ok = hp >= 4 and not errors
    print("health segments:", hp, "| page errors:", errors or "none", "| screenshot:", OUT / "smoke-game.png")
    print("PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    asyncio.run(main())
