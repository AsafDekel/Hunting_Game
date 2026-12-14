#!/usr/bin/env python3
"""WP4: dark mode. A synthetic grey room with one bright 'lamp' stripe is the camera. With dark mode on vs off,
the room outside the flashlight must get much darker, the lamp must stay bright, the flashlight area less dark,
and the frames the models read must be the same. Run from repo root."""
import asyncio, io, subprocess, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, OUT, PORT, serve, chrome  # noqa: E402


def room_camera():
    y4m = OUT / "dark-room.y4m"
    if not y4m.exists():
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi",
                        "-i", "gradients=size=720x1280:c0=0x303030:c1=0x808080:x0=0:y0=0:x1=0:y1=1280:rate=10:duration=3",
                        "-vf", "drawbox=x=0:y=1060:w=720:h=50:color=white:t=fill", "-pix_fmt", "yuv420p", str(y4m)], check=True)
    return y4m


async def run(dark):
    from playwright.async_api import async_playwright
    from PIL import Image
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome(), args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                    f"--use-file-for-fake-video-capture={room_camera()}", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await b.new_context(service_workers="block", viewport={"width": 390, "height": 844}, device_scale_factor=1,
                                  permissions=["camera", "geolocation"], geolocation={"latitude": 32, "longitude": 34.8})
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        await page.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        await page.goto(f"http://127.0.0.1:{PORT}/tools/test/seed.html"); await page.wait_for_function("window.DONE")
        await page.evaluate(f"() => {{ localStorage.setItem('facetag:dark', '{1 if dark else 0}'); localStorage.setItem('facetag:shotHintDone', '1'); }}")
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1")
        await page.evaluate("""() => { DeviceOrientationEvent.requestPermission = async () => 'granted';
          setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 80, gamma: 0 })), 40); }""")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        await page.click("#btn-play")
        await page.wait_for_function("window.__ft.world.oriented && window.__ft.world.brightness != null", timeout=60000)
        await page.wait_for_timeout(2500)
        # the rifle covers the lower corners: hide it, this test measures the dark layer over the camera
        await page.evaluate("() => { window.__ft.world.showGun(false); document.getElementById('gun-canvas').style.display = 'none'; }")
        await page.wait_for_timeout(800)
        # the frame the models read (a canvas copy of the <video>) — must not depend on dark mode
        frame = await page.evaluate("""() => { const v = document.getElementById('game-video'), c = document.createElement('canvas');
            c.width = 64; c.height = 64; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 64, 64);
            const d = g.getImageData(0, 0, 64, 64).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / (d.length / 4); }""")
        png = await page.screenshot()
        await page.screenshot(path=str(OUT / f"dark-{'on' if dark else 'off'}.png"))
        info = await page.evaluate("({ hidden: document.getElementById('darkness').hidden, brightness: window.__ft.world.brightness })")
        await b.close()
    img = Image.open(io.BytesIO(png)).convert("L")
    mean = lambda x0, y0, x1, y1: sum(img.crop((x0, y0, x1, y1)).tobytes()) / ((x1 - x0) * (y1 - y0))
    return {"outside": mean(90, 805, 140, 830), "lamp": mean(90, 758, 140, 782), "inside": mean(130, 440, 170, 470),
            "frame": frame, "errors": errors, **info}


async def main():
    httpd = serve()
    off, on = await run(False), await run(True)
    httpd.shutdown()
    print("off:", {k: round(v, 1) if isinstance(v, float) else v for k, v in off.items()})
    print("on: ", {k: round(v, 1) if isinstance(v, float) else v for k, v in on.items()})
    drop = lambda k: 1 - on[k] / off[k]
    print(f"darker by: outside {drop('outside'):.0%}, flashlight {drop('inside'):.0%}, lamp {drop('lamp'):.0%}")
    problems = []
    if off["hidden"] is not True or on["hidden"] is not False: problems.append("dark layer visibility wrong")
    if not 0.35 <= drop("outside") <= 0.8: problems.append(f"room outside the flashlight darker by {drop('outside'):.0%} (want 35–80%)")
    if drop("lamp") > 0.1: problems.append(f"the lamp lost {drop('lamp'):.0%} (want ≤ 10%)")
    if not drop("inside") < drop("outside") - 0.15: problems.append("the flashlight area is not clearly lighter")
    if abs(on["frame"] - off["frame"]) > 3: problems.append(f"model frames changed ({off['frame']:.1f} vs {on['frame']:.1f})")
    if on["errors"] or off["errors"]: problems.append("page errors: " + "; ".join((on["errors"] + off["errors"])[:3]))
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
