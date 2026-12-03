import json

from conftest import collection

CSV_PROMPT = (
    "读取附件 transactions.csv。使用精确十进制计算总额，"
    "创建 outputs/summary.json，结构为 {\"rowCount\":整数,\"total\":\"金额两位小数\",\"categories\":{"
    "\"餐饮\":\"两位小数\",\"交通\":\"两位小数\",\"房租\":\"两位小数\",\"娱乐\":\"两位小数\"}}。"
    "逐行处理，不估算。"
)
CSV_EXPECTED = {
    "rowCount": 6, "total": "1287.00",
    "categories": {"餐饮": "42.00", "交通": "10.00", "房租": "1200.00", "娱乐": "35.00"},
}


def result_file(api, session_id, run_id, filename):
    candidates = [
        file for file in collection(api.get(f"/api/sessions/{session_id}/files"), "files")
        if file["runId"] == run_id and file["displayName"] == filename
        and file["kind"] in {"artifact_output", "artifact_code"}
    ]
    assert len(candidates) == 1, f"期望该轮唯一成果 {filename}，实际为 {candidates}"
    return candidates[0]


def result_json(api, file):
    response = api.get(f"/api/files/{file['id']}/download")
    assert response.status_code == 200, response.text
    return json.loads(response.content)
