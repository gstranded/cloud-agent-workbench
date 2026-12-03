import uuid
import json
import csv
import io
from pathlib import Path

import pytest
from playwright.sync_api import expect
from conftest import collection, poll_run
from support.materials import CSV_EXPECTED, CSV_PROMPT, result_file

pytestmark = pytest.mark.browser
FIXTURES = Path(__file__).parents[1] / "fixtures"


def open_session(page, session):
    page.get_by_test_id(f"session-{session['id']}").click()
    expect(page.get_by_test_id("composer")).to_be_visible()


def test_f_ui_001_initial_layout_and_no_console_exception(workbench):
    page = workbench
    for selector in ("session-list", "session-new", "composer", "send", "artifacts"):
        expect(page.get_by_test_id(selector)).to_be_visible()
    assert page.locator("body").evaluate("(body) => body.scrollWidth <= innerWidth + 2")


def test_f_ui_002_create_session_from_button(workbench, api):
    page = workbench
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/sessions")) as event:
        page.get_by_test_id("session-new").click()
    result = event.value.json()
    session_id = result.get("session", result)["id"]
    try:
        selected = page.get_by_test_id(f"session-{session_id}")
        expect(selected).to_be_visible()
        expect(selected).to_have_attribute("aria-current", "true")
    finally:
        assert api.delete(f"/api/sessions/{session_id}").status_code in (200, 204)


def test_f_ui_003_empty_message_cannot_submit(workbench, new_session):
    page = workbench
    s = new_session(); page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id("composer").fill("   ")
    expect(page.get_by_test_id("send")).to_be_disabled()


def test_f_ui_004_drafts_isolated_by_session(workbench, new_session):
    page = workbench
    a, b = new_session("qa-A"), new_session("qa-B")
    page.reload(); page.wait_for_load_state("networkidle")
    open_session(page, a); page.get_by_test_id("composer").fill("A 尚未发送")
    open_session(page, b); expect(page.get_by_test_id("composer")).to_have_value("")
    page.get_by_test_id("composer").fill("B 尚未发送")
    open_session(page, a); expect(page.get_by_test_id("composer")).to_have_value("A 尚未发送")
    open_session(page, b); expect(page.get_by_test_id("composer")).to_have_value("B 尚未发送")


def test_f_ui_005_upload_chinese_filename(workbench, new_session):
    page = workbench
    s = new_session(); page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id("upload").set_input_files({
        "name": "中文材料.csv", "mimeType": "text/csv", "buffer": "名称,金额\n地铁,4.5".encode(),
    })
    page.get_by_test_id("artifacts").get_by_role("button", name="材料 (1)", exact=True).click()
    expect(page.get_by_test_id("artifacts")).to_contain_text("中文材料.csv")


def test_f_ui_006_unsupported_file_has_readable_error(workbench, new_session):
    page = workbench
    s = new_session(); page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id("upload").set_input_files({"name": "bad.exe", "mimeType": "application/octet-stream", "buffer": b"x"})
    expect(page.get_by_test_id("error")).to_be_visible()
    expect(page.get_by_test_id("error")).not_to_have_text("")


@pytest.mark.parametrize("width,height", [(390, 844), (768, 1024), (1440, 900)])
def test_f_ui_007_responsive_layout_has_no_horizontal_overflow(workbench, width, height):
    page = workbench
    page.set_viewport_size({"width": width, "height": height})
    main = page.locator("main").bounding_box()
    assert main is not None and main["width"] > 0, f"任务输入所在主栏被两侧栏挤没：{main}"
    expect(page.get_by_test_id("composer")).to_be_visible()
    expect(page.get_by_test_id("send")).to_be_visible()
    expect(page.get_by_test_id("composer")).to_be_in_viewport(ratio=1)
    expect(page.get_by_test_id("send")).to_be_in_viewport(ratio=1)
    assert page.locator("body").evaluate("(body) => body.scrollWidth <= innerWidth + 2")


def test_f_ui_008_session_titles_do_not_execute_html(workbench, new_session):
    page = workbench
    s = new_session('<img src=x onerror="window.__qa_xss=1">')
    page.reload(); page.wait_for_load_state("networkidle")
    expect(page.get_by_test_id(f"session-{s['id']}")).to_contain_text("<img")
    assert page.evaluate("window.__qa_xss") is None


@pytest.mark.agent
def test_f_ui_009_real_send_refresh_and_result(workbench, new_session, agent_permission, api):
    page = workbench
    s = new_session(); page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id("composer").fill("创建 outputs/browser-result.txt，内容为 browser-ok。")
    with page.expect_response(
        lambda response: response.request.method == "POST"
        and response.url.endswith(f"/api/sessions/{s['id']}/runs"),
    ) as submitted:
        page.get_by_test_id("send").click()
    run = entity_like(submitted.value.json(), "run")
    saved = poll_run(api, run["id"])
    assert saved["status"] == "succeeded", saved
    expect(page.get_by_test_id("run-status")).to_contain_text("成功", timeout=15000)
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    expect(page.get_by_test_id("artifacts")).to_contain_text("browser-result.txt", timeout=10000)


@pytest.mark.agent
def test_f_ui_010_download_contains_actual_result(workbench, new_session, submit, api):
    page = workbench
    s = new_session()
    run = submit(s["id"], "创建 outputs/download.txt，内容严格为 downloaded-ok。")
    from conftest import poll_run
    assert poll_run(api, run["id"])["status"] == "succeeded"
    files = collection(api.get(f"/api/sessions/{s['id']}/files"), "files")
    f = next(x for x in files if x["runId"] == run["id"] and x["displayName"].endswith("download.txt"))
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    with page.expect_download() as event:
        page.get_by_test_id(f"download-{f['id']}").click()
    assert Path(event.value.path()).read_bytes() == b"downloaded-ok"


@pytest.mark.agent
def test_f_ui_011_html_preview_sandbox_and_csp(workbench, new_session, submit, api):
    page = workbench
    s = new_session()
    run = submit(s["id"], "创建 code/index.html，自包含 HTML，显示名为“加一”的按钮与 id=count 的计数器，"
                 "计数器初始文本严格为0，点击按钮后计数器文本严格为1，使用离线内联脚本。")
    from conftest import poll_run
    assert poll_run(api, run["id"])["status"] == "succeeded"
    files = collection(api.get(f"/api/sessions/{s['id']}/files"), "files")
    f = next(x for x in files if x["runId"] == run["id"] and x["displayName"].endswith("index.html"))
    response = api.get(f"/api/files/{f['id']}/preview")
    assert response.status_code == 200
    csp = response.headers["content-security-policy"]
    for directive in ("default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"):
        assert directive in csp
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id(f"preview-{f['id']}").click()
    frame = page.get_by_test_id("html-preview")
    expect(frame).to_be_visible()
    tokens = set(frame.get_attribute("sandbox").split())
    assert {"allow-scripts", "allow-downloads"} <= tokens
    assert not tokens & {"allow-same-origin", "allow-top-navigation", "allow-forms", "allow-popups"}
    preview = page.frame_locator('[data-testid="html-preview"]')
    expect(preview.locator("#count")).to_have_text("0")
    preview.get_by_role("button", name="加一", exact=True).click()
    expect(preview.locator("#count")).to_have_text("1")


@pytest.mark.agent
def test_f_ui_012_page_close_does_not_cancel_task(workbench, new_session, submit, api):
    page = workbench
    s = new_session()
    run = submit(s["id"], "执行 python3 等待 3 秒后创建 outputs/after-close.txt，内容为 finished。")
    page.close()
    from conftest import poll_run
    assert poll_run(api, run["id"])["status"] == "succeeded"


@pytest.mark.agent
def test_f_ui_013_upload_analyze_preview_and_download(workbench, new_session, agent_permission, api):
    page = workbench
    s = new_session()
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    with page.expect_response(
        lambda response: response.request.method == "POST"
        and response.url.endswith(f"/api/sessions/{s['id']}/uploads"),
    ) as uploaded:
        page.get_by_test_id("upload").set_input_files(str(FIXTURES / "transactions.csv"))
    assert uploaded.value.status == 201
    input_files = uploaded.value.json()["files"]
    assert len(input_files) == 1
    material = input_files[0]
    pane = page.get_by_test_id("artifacts")
    pane.get_by_role("button", name="材料 (1)", exact=True).click()
    expect(pane).to_contain_text("transactions.csv")
    page.get_by_test_id(f"preview-{material['id']}").click()
    expect(page.get_by_role("table").locator("tbody tr")).to_have_count(6)
    expect(page.get_by_role("table")).to_contain_text("T006")
    page.keyboard.press("Escape")

    page.get_by_test_id("composer").fill(CSV_PROMPT)
    with page.expect_response(
        lambda response: response.request.method == "POST"
        and response.url.endswith(f"/api/sessions/{s['id']}/runs"),
    ) as submitted:
        page.get_by_test_id("send").click()
    assert submitted.value.status == 202
    body = submitted.value.request.post_data_json
    assert body["fileIds"] == [material["id"]], "浏览器必须把真实上传材料引用传给 Agent"
    run = entity_like(submitted.value.json(), "run")
    assert poll_run(api, run["id"])["status"] == "succeeded"
    expect(page.get_by_test_id("run-status")).to_contain_text("成功", timeout=15000)
    out = result_file(api, s["id"], run["id"], "summary.json")
    pane.get_by_role("button", name="成果 (1)", exact=True).click()
    page.get_by_test_id(f"preview-{out['id']}").click()
    expect(page.locator("pre")).to_contain_text("1287.00")
    page.keyboard.press("Escape")
    with page.expect_download() as download:
        page.get_by_test_id(f"download-{out['id']}").click()
    assert json.loads(Path(download.value.path()).read_bytes()) == CSV_EXPECTED

    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    expect(pane).to_contain_text("summary.json")
    pane.get_by_role("button", name="材料 (1)", exact=True).click()
    with page.expect_download() as download:
        page.get_by_test_id(f"download-{material['id']}").click()
    assert Path(download.value.path()).read_bytes() == (FIXTURES / "transactions.csv").read_bytes()


def entity_like(data, key):
    value = data.get(key, data)
    assert isinstance(value, dict)
    return value


def test_f_ui_014_csv_preview_quotes_newlines_clipping_and_full_download(workbench, new_session, api):
    page = workbench
    s = new_session()
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(["名称", "备注", "金额"])
    writer.writerow(["商品,含逗号", '他说"你好"', "1.00"])
    writer.writerow(["多行名称", "第一行\n第二行", "2.00"])
    for index in range(203):
        writer.writerow([f"条目{index}", "普通备注", "3.00"])
    content = buffer.getvalue().encode()
    uploaded = api.post(f"/api/sessions/{s['id']}/uploads",
                        files={"files": ("复杂表格.csv", content)})
    assert uploaded.status_code == 201, uploaded.text
    file = uploaded.json()["files"][0]
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    pane = page.get_by_test_id("artifacts")
    pane.get_by_role("button", name="材料 (1)", exact=True).click()
    page.get_by_test_id(f"preview-{file['id']}").click()
    table = page.get_by_role("table")
    expect(table.locator("tbody tr")).to_have_count(200)
    expect(table.locator("tbody tr").nth(0)).to_contain_text("商品,含逗号")
    expect(table.locator("tbody tr").nth(0)).to_contain_text('他说"你好"')
    expect(table.locator("tbody tr").nth(1)).to_contain_text("第一行\n第二行")
    expect(page.get_by_text("共 3 列 · 205 行数据（仅预览前 200 行，完整数据请下载）")).to_be_visible()
    page.keyboard.press("Escape")
    with page.expect_download() as download:
        page.get_by_test_id(f"download-{file['id']}").click()
    downloaded = Path(download.value.path()).read_bytes()
    assert downloaded == content
    assert len(list(csv.reader(io.StringIO(downloaded.decode())))) == 206


def test_f_ui_015_markdown_preview_preserves_text_without_script_execution(workbench, new_session, api):
    page = workbench
    s = new_session()
    content = (FIXTURES / "unsafe.md").read_bytes()
    response = api.post(f"/api/sessions/{s['id']}/uploads", files={"files": ("unsafe.md", content)})
    assert response.status_code == 201, response.text
    file = response.json()["files"][0]
    page.reload(); page.wait_for_load_state("networkidle"); open_session(page, s)
    page.get_by_test_id("artifacts").get_by_role("button", name="材料 (1)", exact=True).click()
    page.get_by_test_id(f"preview-{file['id']}").click()
    expect(page.locator(".editorial-prose")).to_contain_text("正常中文段落应该可读")
    assert page.evaluate("window.__qa_xss") is None
    assert page.locator(".editorial-prose script,.editorial-prose img[onerror]").count() == 0
    assert page.locator('.editorial-prose a[href^="javascript:"]').count() == 0
