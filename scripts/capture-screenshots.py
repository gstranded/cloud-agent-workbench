import os
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "evidence" / "screenshots"
OUT.mkdir(parents=True, exist_ok=True)
BASE = os.environ.get("WORKBENCH_URL", "http://127.0.0.1:3000")

verif = json.loads((ROOT / "evidence" / "results" / "verification.json").read_text("utf-8"))
code_sess = verif["checks"]["codeSession"]["sessionId"]
daily_sess = verif["checks"]["dailySession"]["sessionId"]
report_id = verif["checks"]["dailySession"]["round2"]["reportId"]

with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
    page = context.new_page()

    # 1. Code session workbench view
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_selector('[data-testid="workbench"]')
    page.click(f'[data-testid="session-{code_sess}"]')
    page.wait_for_timeout(1000)
    page.screenshot(path=str(OUT / "01-code-workbench.png"))

    # 2. Open Round 2 code/index.html sandboxed preview & upload fixtures/sample.csv inside iframe!
    preview_btns = page.locator('[data-testid="artifacts"] button:has-text("运行")')
    if preview_btns.count() > 0:
        preview_btns.first.click()
        page.wait_for_selector('[data-testid="html-preview"]')
        page.wait_for_timeout(800)
        iframe = page.frame_locator('[data-testid="html-preview"]')
        file_input = iframe.locator('input[type="file"]').first
        if file_input.count() > 0:
            file_input.set_input_files(str(ROOT / "fixtures" / "sample.csv"))
            page.wait_for_timeout(1200)
        page.screenshot(path=str(OUT / "02-html-tool-preview.png"))
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)

    # 3. Switch to Daily session workbench view
    page.click(f'[data-testid="session-{daily_sess}"]')
    page.wait_for_timeout(1000)
    page.screenshot(path=str(OUT / "03-daily-workbench.png"))

    # 4. Open Round 2 Markdown report preview
    if report_id:
        btn = page.locator(f'[data-testid="preview-{report_id}"]')
        if btn.count() > 0:
            btn.first.click()
            page.wait_for_timeout(900)
            page.screenshot(path=str(OUT / "04-markdown-report-preview.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)

    # 5. Narrow responsive viewport check
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(500)
    page.screenshot(path=str(OUT / "05-responsive-mobile.png"))

    browser.close()
print("Captured 5 screenshots in", OUT)
