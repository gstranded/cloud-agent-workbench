"""从实际测试输出生成机器可核对的全量清单，不估算用例数。"""
import argparse
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--unit", required=True)
parser.add_argument("--discovery", required=True)
parser.add_argument("--api-junit", required=True)
parser.add_argument("--output", required=True)
args = parser.parse_args()
unit = Path(args.unit).read_text()
cases = {}
for match in re.finditer(r"^([✔✖﹣]) (U-[A-Z]+-\d+) (.*)$", unit, re.M):
    symbol, case_id, description = match.groups()
    cases.setdefault(case_id, {"id": case_id, "description": description,
                              "status": {"✔": "passed", "✖": "failed", "﹣": "skipped"}[symbol]})
totals = {key: int(value) for key, value in re.findall(r"^ℹ (tests|pass|fail|skipped) (\d+)$", unit, re.M)}
assert len(cases) == totals["tests"], "Node 全量输出与统计不一致"
discovery = Path(args.discovery).read_text()
python_cases = [line for line in discovery.splitlines() if re.match(r"^(api|browser)/.*::", line)]
assert len(python_cases) == len(set(python_cases)), "Python ID 重复"
api_cases = []
for item in ET.parse(args.api_junit).getroot().iter("testcase"):
    status = "failed" if item.find("failure") is not None or item.find("error") is not None else (
        "skipped" if item.find("skipped") is not None else "passed")
    api_cases.append({"name": item.attrib["name"], "class": item.attrib.get("classname"),
                      "timeSeconds": float(item.attrib.get("time", 0)), "status": status})
result = {
    "unit": {"totals": totals, "cases": list(cases.values())},
    "python": {"discovered": len(python_cases), "cases": python_cases},
    "apiFixture": {"executed": len(api_cases), "cases": api_cases},
    "totalAutomatedDiscovered": len(cases) + len(python_cases),
    "boundary": "API fixture 使用真实 HTTP/应用/SQLite/文件模块与受控 Agent/Runner，未验证真实模型或前端。",
}
Path(args.output).write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({"unit": totals, "pythonDiscovered": len(python_cases),
                  "apiFixture": len(api_cases), "automatedTotal": result["totalAutomatedDiscovered"]},
                 ensure_ascii=False))
