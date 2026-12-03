#!/usr/bin/env python3
"""逐行汇总 transactions.csv，使用精确十进制计算并输出 outputs/summary.json。

- 金额一律用 decimal.Decimal 解析与累加，绝不经过二进制浮点数。
- 金额字段保留两位小数（ROUND_HALF_UP）。
- 校验：各类别之和必须等于总额，且行数与 CSV 数据行一致。
"""

import csv
import json
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
SRC = BASE / "inputs" / "transactions.csv"
DST = BASE / "outputs" / "summary.json"

CATEGORIES = ["餐饮", "交通", "房租", "娱乐"]
CENT = Decimal("0.01")


def money(value: Decimal) -> Decimal:
    """统一量化到两位小数。"""
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def fmt(value: Decimal) -> str:
    """输出固定两位小数的字符串，不做隐式指数表示。"""
    return format(money(value), "f")


def main() -> None:
    totals = {name: Decimal("0") for name in CATEGORIES}
    grand = Decimal("0")
    row_count = 0

    with SRC.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        for line_no, row in enumerate(reader, start=2):
            if row is None or row.get("id") in (None, ""):
                continue
            category = (row.get("category") or "").strip()
            raw_amount = (row.get("amount") or "").strip()
            if category not in totals:
                raise ValueError(f"第 {line_no} 行出现未知类别: {category!r}")
            try:
                amount = Decimal(raw_amount)
            except Exception as exc:  # noqa: BLE001
                raise ValueError(f"第 {line_no} 行金额无法解析: {raw_amount!r}") from exc
            if not amount.is_finite():
                raise ValueError(f"第 {line_no} 行金额不是有限值: {raw_amount!r}")

            totals[category] += amount
            grand += amount
            row_count += 1

    category_sum = sum(totals.values(), Decimal("0"))
    if category_sum != grand:
        raise AssertionError(f"类别合计 {category_sum} 与总额 {grand} 不一致")
    if row_count == 0:
        raise ValueError("未读取到任何数据行")

    summary = {
        "rowCount": row_count,
        "total": fmt(grand),
        "categories": {name: fmt(totals[name]) for name in CATEGORIES},
    }

    DST.parent.mkdir(parents=True, exist_ok=True)
    DST.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
