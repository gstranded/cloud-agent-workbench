import hashlib
import json
import uuid
from pathlib import Path

import pytest
from conftest import collection, entity, poll_run
from support.materials import CSV_EXPECTED, CSV_PROMPT, result_file, result_json

FIXTURES = Path(__file__).parents[1] / "fixtures"


def error(response, status, code=None):
    assert response.status_code == status, response.text
    data = response.json()["error"]
    assert isinstance(data["code"], str) and data["code"]
    assert isinstance(data["message"], str) and data["message"]
    if code:
        assert data["code"] == code, data
    assert "stack" not in data


def upload(api, session_id, name="note.txt", data=b"hello"):
    response = api.post(f"/api/sessions/{session_id}/uploads", files={"files": (name, data)})
    assert response.status_code in (200, 201), response.text
    return collection_like(response, "files")


def collection_like(response, key):
    data = response.json()
    data = data[key] if isinstance(data, dict) else data
    assert isinstance(data, list) and data, response.text
    return data


def test_f_api_001_health_schema_and_no_secret(api):
    response = api.get("/api/health")
    assert response.status_code == 200
    h = response.json()
    assert h["apiVersion"] == 1
    assert h["status"] in ("ok", "degraded")
    assert isinstance(h["configured"], bool)
    assert isinstance(h["missingConfig"], list)
    assert h["agent"]["provider"] == "codex"
    assert 0 <= h["activeRuns"] <= h["maxConcurrentRuns"]
    assert "apiKey" not in h and "AGENT_API_KEY=" not in response.text


def test_f_api_002_create_list_history_and_delete(api, new_session):
    s = new_session("qa-中文 🚀")
    assert s["provider"] == "codex" and s["providerThreadId"] is None
    sessions = collection(api.get("/api/sessions"), "sessions")
    assert sum(x["id"] == s["id"] for x in sessions) == 1
    history = api.get(f"/api/sessions/{s['id']}/messages").json()
    assert history["messages"] == [] and history["runs"] == []
    assert api.delete(f"/api/sessions/{s['id']}").status_code in (200, 204)
    error(api.get(f"/api/sessions/{s['id']}/messages"), 404, "SESSION_NOT_FOUND")


@pytest.mark.parametrize("path", [
    "/api/sessions/missing/messages", "/api/sessions/missing/files",
    "/api/runs/missing", "/api/files/missing/content",
    "/api/files/missing/download", "/api/files/missing/preview",
])
def test_f_api_003_unknown_resource_returns_json_404(api, path):
    error(api.get(path), 404)


@pytest.mark.parametrize("payload", [
    {}, {"requestId": "r", "message": "", "fileIds": []},
    {"requestId": "r", "message": "   ", "fileIds": []},
    {"requestId": "", "message": "hi", "fileIds": []},
    {"requestId": "r", "message": 5, "fileIds": []},
    {"requestId": "r", "message": "hi", "fileIds": "a"},
    {"requestId": "r", "message": "hi", "fileIds": [None]},
    {"requestId": "r", "message": "hi", "fileIds": [], "resetThread": "yes"},
])
def test_f_api_004_invalid_run_body_rejected_before_execution(api, new_session, payload):
    s = new_session()
    error(api.post(f"/api/sessions/{s['id']}/runs", json=payload), 400)
    assert api.get(f"/api/sessions/{s['id']}/messages").json()["runs"] == []


def test_f_api_005_malformed_json_is_standard_error(api, new_session):
    s = new_session()
    error(api.post(f"/api/sessions/{s['id']}/runs", content="{broken",
                   headers={"Content-Type": "application/json"}), 400)


def test_f_api_006_upload_list_content_download_byte_equality(api, new_session):
    s = new_session()
    data = "交通,金额\n地铁,4.50\n🌏".encode()
    files = upload(api, s["id"], "账单.csv", data)
    f = files[0]
    assert f["kind"] == "input" and f["size"] == len(data)
    assert f["sha256"] == hashlib.sha256(data).hexdigest()
    assert any(x["id"] == f["id"] for x in collection(api.get(f"/api/sessions/{s['id']}/files"), "files"))
    preview = api.get(f"/api/files/{f['id']}/content").json()
    assert preview["content"] == data.decode() and preview["truncated"] is False
    downloaded = api.get(f"/api/files/{f['id']}/download")
    assert downloaded.content == data
    assert downloaded.headers["content-disposition"].lower().startswith("attachment")
    assert "filename" in downloaded.headers["content-disposition"].lower()


@pytest.mark.parametrize("name,data", [
    ("a.exe", b"text"), (".env", b"secret"), ("bad.txt", bytes([0xff])),
    ("bad.txt", bytes([0xc3, 0x28])), ("bad.txt", b"a\x00b"),
])
def test_f_api_007_invalid_upload_rejected(api, new_session, name, data):
    s = new_session()
    response = api.post(f"/api/sessions/{s['id']}/uploads", files={"files": (name, data)})
    error(response, 415, "FILE_TYPE_UNSUPPORTED")
    assert collection(api.get(f"/api/sessions/{s['id']}/files"), "files") == []


def test_f_api_008_eleven_uploads_rejected(api, new_session):
    s = new_session()
    files = [("files", (f"{i}.txt", b"x")) for i in range(11)]
    error(api.post(f"/api/sessions/{s['id']}/uploads", files=files), 413, "UPLOAD_TOO_LARGE")


@pytest.mark.large
def test_f_api_009_single_file_over_20_mib_rejected(api, new_session):
    s = new_session()
    error(api.post(f"/api/sessions/{s['id']}/uploads",
                   files={"files": ("big.txt", b"A" * (20 * 1024 * 1024 + 1))}), 413, "UPLOAD_TOO_LARGE")


def test_f_api_010_same_name_uploads_are_distinct(api, new_session):
    s = new_session()
    a = upload(api, s["id"], data=b"first")[0]
    b = upload(api, s["id"], data=b"second")[0]
    assert a["id"] != b["id"]
    assert api.get(f"/api/files/{a['id']}/download").content == b"first"
    assert api.get(f"/api/files/{b['id']}/download").content == b"second"


@pytest.mark.p1
def test_f_api_011_rename_and_blank_rejection(api, new_session):
    s = new_session()
    response = api.patch(f"/api/sessions/{s['id']}", json={"title": "新标题"})
    assert response.status_code == 200, response.text
    assert any(x["title"] == "新标题" for x in collection(api.get("/api/sessions"), "sessions") if x["id"] == s["id"])
    error(api.patch(f"/api/sessions/{s['id']}", json={"title": "   "}), 400)


@pytest.mark.agent
def test_f_api_012_idempotency_and_payload_conflict(api, new_session, agent_permission):
    s = new_session()
    body = {"requestId": uuid.uuid4().hex, "message": "创建 outputs/idempotent.txt，内容为 test。", "fileIds": []}
    a = api.post(f"/api/sessions/{s['id']}/runs", json=body)
    assert a.status_code == 202, a.text
    b = api.post(f"/api/sessions/{s['id']}/runs", json=body)
    assert b.status_code in (200, 202), b.text
    assert entity(a, "run")["id"] == entity(b, "run")["id"]
    error(api.post(f"/api/sessions/{s['id']}/runs", json={**body, "message": "不同内容"}), 409, "IDEMPOTENCY_CONFLICT")
    r = poll_run(api, entity(a, "run")["id"])
    assert r["status"] == "succeeded", r
    history = api.get(f"/api/sessions/{s['id']}/messages").json()
    assert len(history["runs"]) == 1
    assert sum(m["role"] == "user" for m in history["messages"]) == 1


@pytest.mark.agent
def test_f_api_013_foreign_attachment_rejected(api, new_session, agent_permission):
    a, b = new_session(), new_session()
    foreign = upload(api, b["id"])[0]
    response = api.post(f"/api/sessions/{a['id']}/runs", json={
        "requestId": uuid.uuid4().hex, "message": "读附件", "fileIds": [foreign["id"]],
    })
    assert response.status_code in (400, 403, 404), response.text
    assert api.get(f"/api/sessions/{a['id']}/messages").json()["runs"] == []


@pytest.mark.agent
def test_f_api_014_real_file_correctness_and_usage(api, completed_run):
    s, run = completed_run
    assert run["exitCode"] == 0
    for field in ("queueMs", "execMs", "collectMs"):
        assert isinstance(run[field], (int, float)) and run[field] >= 0
    assert run["usage"]["inputTokens"] > 0
    files = collection(api.get(f"/api/sessions/{s['id']}/files"), "files")
    outputs = [f for f in files if f["runId"] == run["id"] and f["displayName"].endswith("qa-result.txt")]
    assert len(outputs) == 1
    assert api.get(f"/api/files/{outputs[0]['id']}/download").content == b"qa-ok"


@pytest.mark.agent
def test_f_api_015_sse_replay_monotonic_and_done(api, completed_run):
    _, run = completed_run
    events = read_sse(api, run["id"], after=0)
    seqs = [e["id"] for e in events if e["id"] is not None]
    assert seqs and seqs == sorted(set(seqs))
    assert events[-1]["event"] == "done"
    after = seqs[len(seqs) // 2]
    replay = read_sse(api, run["id"], after=after)
    assert [e["id"] for e in replay if e["id"] is not None] == [n for n in seqs if n > after]


@pytest.mark.agent
@pytest.mark.parametrize("after", ["-1", "1.5", "NaN", "abc"])
def test_f_api_016_invalid_sse_cursor(api, completed_run, after):
    _, run = completed_run
    error(api.get(f"/api/runs/{run['id']}/events", params={"after": after}), 400)


@pytest.mark.agent
def test_f_api_017_sse_cursor_max_of_header_and_query(api, completed_run):
    _, run = completed_run
    events = read_sse(api, run["id"], after=0)
    seqs = [e["id"] for e in events if e["id"] is not None]
    high = seqs[-2] if len(seqs) > 1 else seqs[-1]
    replay = read_sse(api, run["id"], after=0, headers={"Last-Event-ID": str(high)})
    assert [e["id"] for e in replay if e["id"] is not None] == [n for n in seqs if n > high]


@pytest.mark.agent
def test_f_api_018_resume_context_and_old_snapshot(api, new_session, submit):
    s = new_session()
    first = submit(s["id"], "记住本会话代号 QA-RIVER-73。创建 outputs/memo.txt，内容严格为 first。")
    assert poll_run(api, first["id"])["status"] == "succeeded"
    thread = next(x for x in collection(api.get("/api/sessions"), "sessions") if x["id"] == s["id"])["providerThreadId"]
    assert thread
    old = next(f for f in collection(api.get(f"/api/sessions/{s['id']}/files"), "files")
               if f["runId"] == first["id"] and f["displayName"].endswith("memo.txt"))
    second = submit(s["id"], "将我上一轮说的会话代号写入 outputs/recall.txt，同时把 outputs/memo.txt 改成 second。")
    assert poll_run(api, second["id"])["status"] == "succeeded"
    current = next(x for x in collection(api.get("/api/sessions"), "sessions") if x["id"] == s["id"])
    assert current["providerThreadId"] == thread
    recall = next(f for f in collection(api.get(f"/api/sessions/{s['id']}/files"), "files")
                  if f["runId"] == second["id"] and f["displayName"].endswith("recall.txt"))
    assert b"QA-RIVER-73" in api.get(f"/api/files/{recall['id']}/download").content
    assert api.get(f"/api/files/{old['id']}/download").content == b"first"


@pytest.mark.agent
def test_f_api_019_cancel_idempotent_and_busy_delete(api, new_session, submit):
    s = new_session()
    run = submit(s["id"], "执行 python3 等待 30 秒，然后创建 outputs/done.txt。")
    error(api.delete(f"/api/sessions/{s['id']}"), 409, "SESSION_BUSY")
    first = api.post(f"/api/runs/{run['id']}/cancel")
    assert first.status_code in (200, 202), first.text
    saved = poll_run(api, run["id"], timeout=15)
    assert saved["status"] == "cancelled", saved
    second = api.post(f"/api/runs/{run['id']}/cancel")
    assert entity(second, "run")["status"] == "cancelled"


@pytest.mark.agent
def test_f_api_020_analysis_total_matches_full_input(api, new_session, submit):
    s = new_session()
    f = upload(api, s["id"], "transactions.csv", (FIXTURES / "transactions.csv").read_bytes())[0]
    run = submit(s["id"], CSV_PROMPT, [f["id"]])
    assert poll_run(api, run["id"])["status"] == "succeeded"
    out = result_file(api, s["id"], run["id"], "summary.json")
    assert result_json(api, out) == CSV_EXPECTED


@pytest.mark.agent
def test_f_api_021_meeting_actions_decisions_and_follow_up(api, new_session, submit):
    s = new_session()
    material = (FIXTURES / "meeting.txt").read_bytes()
    uploaded = upload(api, s["id"], "meeting.txt", material)[0]
    prompt = (
        "分析附件 meeting.txt，创建 outputs/meeting.json。结构严格为："
        "{\"actions\":[{\"owner\":\"负责人\",\"task\":\"交付物名称\","
        "\"deadline\":\"YYYY-MM-DD\"}],\"decisions\":[\"已确认事项\"],"
        "\"pending\":[\"待确认事项\"]}。"
        "task只写对应交付物名称，省略负责/完成/执行等过程动作。"
        "已确认和待确认事项逐字提取，已确认句拆成独立事项，移除待确认前缀和句末句号。"
        "从原文提取实际负责人、日期与状态，不遗漏行动项，不把待确认写成已确认。"
    )
    first = submit(s["id"], prompt, [uploaded["id"]])
    assert poll_run(api, first["id"])["status"] == "succeeded"
    original = result_file(api, s["id"], first["id"], "meeting.json")
    expected = {
        "actions": [
            {"owner": "小高", "task": "后端接口", "deadline": "2026-12-05"},
            {"owner": "小林", "task": "前端页面", "deadline": "2026-12-06"},
            {"owner": "小陈", "task": "测试报告", "deadline": "2026-12-07"},
        ],
        "decisions": ["接口契约已确认", "部署采用前端 Nginx 与后端 Node 两个容器"],
        "pending": ["成果包是否需要额外包含使用说明"],
    }
    result = result_json(api, original)
    assert result.keys() == expected.keys()
    assert sorted(result["actions"], key=lambda item: item["owner"]) == sorted(
        expected["actions"], key=lambda item: item["owner"],
    )
    assert sorted(result["decisions"]) == sorted(expected["decisions"])
    assert result["pending"] == expected["pending"]
    before = api.get(f"/api/files/{original['id']}/download").content
    thread = next(x for x in collection(api.get("/api/sessions"), "sessions") if x["id"] == s["id"])["providerThreadId"]
    assert thread

    second = submit(s["id"], "沿用上一轮 meeting.json 的格式和内容，只把小林的截止日延期一天。"
                    "创建 outputs/meeting-revised.json；其余负责人、任务、已确认与待确认事项保持原样。")
    assert poll_run(api, second["id"])["status"] == "succeeded"
    revised = result_json(api, result_file(api, s["id"], second["id"], "meeting-revised.json"))
    expected["actions"][1]["deadline"] = "2026-12-07"
    assert revised.keys() == expected.keys()
    assert sorted(revised["actions"], key=lambda item: item["owner"]) == sorted(
        expected["actions"], key=lambda item: item["owner"],
    )
    assert sorted(revised["decisions"]) == sorted(expected["decisions"])
    assert revised["pending"] == expected["pending"]
    current = next(x for x in collection(api.get("/api/sessions"), "sessions") if x["id"] == s["id"])
    assert current["providerThreadId"] == thread
    assert api.get(f"/api/files/{original['id']}/download").content == before
    assert api.get(f"/api/files/{uploaded['id']}/download").content == material


def read_sse(api, run_id, after, headers=None):
    events, block = [], {}
    with api.stream("GET", f"/api/runs/{run_id}/events", params={"after": after}, headers=headers,
                    timeout=15) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        for line in response.iter_lines():
            if not line:
                if "data" in block or "event" in block:
                    events.append({"id": int(block["id"]) if "id" in block else None,
                                   "event": block.get("event", "message"), "data": block.get("data", "")})
                    if block.get("event") == "done":
                        break
                block = {}
            elif not line.startswith(":") and ":" in line:
                key, value = line.split(":", 1)
                if key == "data":
                    block[key] = block.get(key, "") + value.lstrip()
                else:
                    block[key] = value.lstrip()
    return events
