#!/usr/bin/env python3
"""A game that was still running when the page opened again (the phone closed it) switches depth off on this phone.
Run from repo root."""
import asyncio, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from smoke import ROOT, PORT, serve, chrome  # noqa: E402


async def main():
    from playwright.async_api import async_playwright
    httpd = serve()
    problems = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome())
        ctx = await b.new_context(service_workers="block")
        page = await ctx.new_page()
        stub = (ROOT / "tools/test/firebase-stub.js").read_text()
        await page.route("**/vendor/firebase.bundle.js", lambda r: r.fulfill(body=stub, content_type="text/javascript"))
        await page.goto(f"http://127.0.0.1:{PORT}/tools/test/seed.html"); await page.wait_for_function("window.DONE")
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        if await page.evaluate("localStorage.getItem('facetag:loading')"): problems.append("loading flag left after a good load")
        if await page.evaluate("Number(localStorage.getItem('facetag:crashes') || 0)") != 0: problems.append("crash counted on a clean start")
        # as if the phone killed the page mid-game (no pagehide): the flag is there before the app starts
        await page.add_init_script("if (location.pathname.endsWith('index.html')) localStorage.setItem('facetag:gameRunning', '1')")
        await page.goto(f"http://127.0.0.1:{PORT}/index.html?test=1")
        await page.wait_for_selector("#screen-home:not([hidden])", timeout=240000)
        n = await page.evaluate("Number(localStorage.getItem('facetag:crashes') || 0)")
        print("crashes counted:", n)
        if n != 1: problems.append(f"crash not counted ({n})")
        await b.close()
    httpd.shutdown()
    print("PASS" if not problems else "FAIL " + "; ".join(problems))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    asyncio.run(main())
