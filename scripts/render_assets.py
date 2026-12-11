"""Render the README artwork in docs/assets/src/*.html to PNG.

Dev tooling only (not shipped in the npm package). Needs Python Playwright with Chromium and the
fonts Archivo Black, DM Sans and Anonymous Pro installed locally.

    python3 scripts/render_assets.py
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs" / "assets" / "src"
OUT = ROOT / "docs" / "assets"

# name -> themes to render
PAGES = {"header": ["light", "dark"], "demo": ["light", "dark"], "flow": ["light", "dark"], "social": ["dark"]}

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(device_scale_factor=2, viewport={"width": 1400, "height": 900})
    for name, themes in PAGES.items():
        for theme in themes:
            page.goto((SRC / f"{name}.html").as_uri() + f"?{theme}")
            page.evaluate("document.fonts.ready")
            target = OUT / (f"{name}.png" if len(themes) == 1 else f"{name}-{theme}.png")
            page.locator("#frame").screenshot(path=str(target), omit_background=True)
            print("wrote", target.relative_to(ROOT))
    browser.close()
