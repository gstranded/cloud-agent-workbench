import os
import json
import time
import uuid
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).parent
TERMINAL = {"succeeded", "failed", "cancelled", "interrupted"}


def need_setting(name, reason):
    value = os.getenv(name)
    if value:
        return value
    if os.getenv("QA_REQUIRE_IMPLEMENTATION") == "1":
        pytest.fail(reason)
    pytest.skip(reason)


@pytest.fixture(scope="session")
def qa_url():
    return need_setting("QA_BASE_URL", "尚未设置 QA_BASE_URL；API/浏览器功能未验收").rstrip("/")


@pytest.fixture(scope="session")
def api(qa_url):
    with httpx.Client(base_url=qa_url, timeout=15, trust_env=False) as client:
        health = client.get("/api/health")
        assert health.status_code == 200, health.text
        yield client


def entity(response, key):
    assert response.is_success, response.text
    data = response.json()
    if isinstance(data, dict) and key in data:
        data = data[key]
    assert isinstance(data, dict), response.text
    return data


def collection(response, key):
    assert response.status_code == 200, response.text
    data = response.json()
    if isinstance(data, dict):
        data = data[key]
    assert isinstance(data, list), response.text
    return data


def poll_run(api, run_id, timeout=None):
    timeout = timeout if timeout is not None else float(os.getenv("QA_RUN_TIMEOUT_SECONDS", "120"))
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = entity(api.get(f"/api/runs/{run_id}"), "run")
        if value["status"] in TERMINAL:
            capture_run(api, value)
            return value
        time.sleep(0.1)
    pytest.fail(f"任务 {run_id} 在 {timeout}s 内未结束")


def capture_run(api, run):
    """只归档 QA 自己轮询的轮次；不读取服务端环境或其他会话。"""
    target = os.getenv("QA_EVIDENCE_DIR")
    if not target:
        return
    directory = Path(target) / f"run-{run['id']}"
    if (directory / "metadata.json").exists():
        return
    directory.mkdir(parents=True, exist_ok=True)
    session_id = run["sessionId"]
    files = collection(api.get(f"/api/sessions/{session_id}/files"), "files")
    history = api.get(f"/api/sessions/{session_id}/messages")
    assert history.status_code == 200, history.text
    metadata = {"run": run, "files": files, "history": history.json()}
    events = api.get(f"/api/runs/{run['id']}/events", params={"after": 0})
    assert events.status_code == 200, events.text
    (directory / "events.sse").write_text(events.text, encoding="utf-8")
    for file in files:
        if file["runId"] != run["id"] or not file["kind"].startswith("artifact_"):
            continue
        # 小型 QA 成果完整归档；大型 ZIP 保留元数据，不额外下载。
        if file["size"] > 1024 * 1024:
            continue
        response = api.get(f"/api/files/{file['id']}/download")
        assert response.status_code == 200, response.text
        name = f"{file['id']}-{Path(file['displayName']).name}"
        (directory / name).write_bytes(response.content)
    (directory / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )


def cleanup_session(api, session_id):
    response = api.delete(f"/api/sessions/{session_id}")
    if response.status_code == 409:
        history = api.get(f"/api/sessions/{session_id}/messages").json()
        for run in history.get("runs", []):
            if run["status"] not in TERMINAL:
                api.post(f"/api/runs/{run['id']}/cancel")
                poll_run(api, run["id"], timeout=10)
        response = api.delete(f"/api/sessions/{session_id}")
    assert response.status_code in (200, 204, 404), f"QA 会话清理失败：{response.text}"


@pytest.fixture
def new_session(api):
    created = []

    def create(title=None):
        result = api.post("/api/sessions", json={"title": title or f"qa-{uuid.uuid4().hex[:8]}"})
        assert result.status_code in (200, 201), result.text
        value = entity(result, "session")
        created.append(value["id"])
        return value

    yield create
    for session_id in reversed(created):
        cleanup_session(api, session_id)


@pytest.fixture(scope="session")
def agent_permission(api):
    need_setting("QA_ALLOW_AGENT_RUNS", "真实 Agent 用例未启用；设置 QA_ALLOW_AGENT_RUNS=1")
    assert os.getenv("QA_ALLOW_AGENT_RUNS") == "1"
    health = api.get("/api/health").json()
    assert health["configured"] is True, "真实 Agent 验收要求服务已配置模型"


@pytest.fixture
def submit(api, agent_permission):
    def execute(session_id, message, file_ids=None, **extra):
        response = api.post(f"/api/sessions/{session_id}/runs", json={
            "requestId": uuid.uuid4().hex, "message": message, "fileIds": file_ids or [], **extra,
        })
        assert response.status_code == 202, response.text
        return entity(response, "run")
    return execute


@pytest.fixture(scope="module")
def completed_run(api, agent_permission):
    # 只读的成果/SSE/游标用例共用一次真实模型调用，减少重复请求。
    session = entity(api.post("/api/sessions", json={"title": f"qa-sample-{uuid.uuid4().hex[:8]}"}), "session")
    try:
        response = api.post(f"/api/sessions/{session['id']}/runs", json={
            "requestId": uuid.uuid4().hex,
            "message": "请创建 outputs/qa-result.txt，内容严格为 qa-ok，不要额外说明。",
            "fileIds": [],
        })
        assert response.status_code == 202, response.text
        saved = poll_run(api, entity(response, "run")["id"])
        assert saved["status"] == "succeeded", saved
        yield session, saved
    finally:
        cleanup_session(api, session["id"])


@pytest.fixture
def workbench(page, qa_url, new_session):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # 页面会自动选最近会话；使用QA自己的空会话，避免其他开发任务的
    # 长连接让初次networkidle等待永远无法结束。仍通过真实API创建。
    seed = new_session("qa-browser-seed")
    page.add_init_script(
        "localStorage.setItem('caw.selectedSessionId', " + json.dumps(seed["id"]) + ");"
    )
    page.goto(os.getenv("QA_BROWSER_URL", qa_url))
    page.wait_for_load_state("networkidle")
    # 实际前端已提供测试协议；等待真实 React 页面，不注入替代 DOM。
    page.get_by_test_id("workbench").wait_for(state="visible")
    yield page
    assert not errors, f"浏览器脚本错误：{errors}"
