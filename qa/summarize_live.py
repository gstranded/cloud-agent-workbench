"""从完整输出和JUnit生成逐项回归清单，保留每轮结果，不估算通过率。"""
import argparse
import collections
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--unit", required=True)
parser.add_argument("--discovery", required=True)
parser.add_argument("--junit", action="append", required=True, help="按实际运行顺序重复传入 label=path")
parser.add_argument("--evidence", required=True)
parser.add_argument("--output", required=True)
args = parser.parse_args()

unit = Path(args.unit).read_text()
unit_cases = {}
for symbol, case_id, description in re.findall(r"^([✔✖﹣]) (U-[A-Z]+-\d+) (.*)$", unit, re.M):
    unit_cases.setdefault(case_id, {
        "id": case_id, "description": description,
        "status": {"✔": "passed", "✖": "failed", "﹣": "skipped"}[symbol],
    })
unit_totals = {key: int(value) for key, value in re.findall(
    r"^ℹ (tests|pass|fail|skipped) (\d+)$", unit, re.M,
)}
assert len(unit_cases) == unit_totals["tests"], "Node完整输出与总数不一致"
python_ids = [
    line.removeprefix("qa/") for line in Path(args.discovery).read_text().splitlines()
    if re.match(r"^(qa/)?(api|browser)/.*::", line)
]
assert len(python_ids) == len(set(python_ids)), "Python发现ID重复"
executions, latest = [], {}
for argument in args.junit:
    label, path = argument.split("=", 1)
    cases = []
    for item in ET.parse(path).getroot().iter("testcase"):
        status = ("error" if item.find("error") is not None else "failed" if item.find("failure") is not None
                  else "skipped" if item.find("skipped") is not None else "passed")
        case = {
            "class": item.attrib.get("classname", ""), "name": item.attrib["name"],
            "status": status, "timeSeconds": float(item.attrib.get("time", 0)),
        }
        failure = item.find("failure")
        if failure is None:
            failure = item.find("error")
        if failure is not None:
            case["message"] = failure.attrib.get("message", "")
        cases.append(case)
        latest[(case["class"], case["name"])] = {**case, "lastExecution": label}
    executions.append({
        "label": label, "junit": path, "cases": cases,
        "totals": dict(collections.Counter(case["status"] for case in cases)),
    })
assert len(latest) <= len(python_ids), "JUnit结果多于发现数，检查重复类名或选择器"
runs = []
for path in sorted(Path(args.evidence).glob("run-*/metadata.json")):
    record = json.loads(path.read_text())
    run = record["run"]
    runs.append({
        **{key: run.get(key) for key in (
            "id", "sessionId", "status", "errorCode", "errorStage", "errorMessage",
            "queueMs", "execMs", "collectMs", "usage",
        )},
        "artifactCount": sum(
            file["runId"] == run["id"] and file["kind"].startswith("artifact_")
            for file in record["files"]
        ),
        "evidence": str(path),
    })
result = {
    "automatedDiscovered": len(unit_cases) + len(python_ids),
    "unit": {"totals": unit_totals, "cases": list(unit_cases.values())},
    "pythonDiscovered": python_ids,
    "executions": executions,
    "latestPythonCases": list(latest.values()),
    "latestPythonTotals": dict(collections.Counter(case["status"] for case in latest.values())),
    "pythonNotExecutedCount": len(python_ids) - len(latest),
    "realRuns": runs,
    "realRunTotals": dict(collections.Counter(run["status"] for run in runs)),
    "boundaries": [
        "夹具与真实模型结果分开；error表示前置失败，不把它当业务断言通过。",
        "同一用例多次运行只在latest计一次，executions保留全部原始轮次。",
        "Python/Node耗时包含测试开销；execMs为服务端记录的实际轮次运行时长。",
        "失败的模型轮次不能证明续聊、材料分析正确性、成果或成功SSE通过。",
    ],
}
output = Path(args.output)
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({
    "automated": result["automatedDiscovered"], "unit": unit_totals,
    "python": result["latestPythonTotals"], "notExecuted": result["pythonNotExecutedCount"],
    "realRuns": result["realRunTotals"],
}, ensure_ascii=False))
