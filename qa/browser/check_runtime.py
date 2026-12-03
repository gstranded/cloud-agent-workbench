"""只验证浏览器环境可启动；不计入应用功能验收。"""
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        page = browser.new_page()
        page.goto("about:blank")
        assert page.evaluate("1 + 1") == 2
        print("Chromium headless launch: PASS; application tests not executed")
    finally:
        browser.close()
