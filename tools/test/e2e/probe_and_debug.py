#!/usr/bin/env python3
"""probe.html fills every field (desktop Chrome); ?debug=1 shows the overlay in a game. Run from the repo root."""
import asyncio, json, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, OUT, PORT, serve, fake_camera, chrome  # noqa: E402


async def main():
    from playwright.async_api import async_playwright
    httpd, cam = serve(), fake_camera()
    problems = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome(), args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                    f"--use-file-for-fake-video-capture={cam}", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, permissions=["camera", "geolocation"], geolocation={"latitude": 32, "longitude": 34.8})
        page = await ctx.new_page()
        await page.goto(f"http://127.0.0.1:{PORT}/probe.html")
        await page.click("#go")
        await page.wait_for_function("document.getElementById('log').textContent.includes('סיום')", timeout=600000)
        await page.evaluate("document.getElementById('copy').disabled = false")
        text = await page.evaluate("document.getElementById('log').textContent")
        for key in ["device", "sensors", "camera", "webgpu", "webxrAR", "model:arcface:wasm", "model:yolo-seg:wasm"]:
            if key + ":" not in text: problems.append("probe missing " + key)
        print(text)
        # debug overlay in the game
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        page2 = await ctx.new_page()
        await page2.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        await page2.goto(f"http://127.0.0.1:{PORT}/tools/test/seed.html"); await page2.wait_for_function("window.DONE")
        await page2.goto(f"http://127.0.0.1:{PORT}/index.html?test=1&debug=1")
        await page2.evaluate("DeviceOrientationEvent.requestPermission = async () => 'granted'")
        await page2.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        await page2.click("#btn-play")
        await page2.wait_for_timeout(8000)
        panel = await page2.evaluate("document.getElementById('debug-panel')?.innerText || ''")
        print("PANEL:", panel)
        if "fps" not in panel: problems.append("debug panel missing")
        await page2.screenshot(path=str(OUT / "debug-overlay.png"))
        await b.close()
    httpd.shutdown()
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
