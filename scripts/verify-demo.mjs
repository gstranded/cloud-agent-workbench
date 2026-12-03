import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

const sampleText = await readFile(path.join(root, "fixtures/sample.csv"), "utf8");
const sampleRows = parseCsv(sampleText);
const sampleHeader = sampleRows[0];
const sampleData = sampleRows.slice(1);
let sampleEmptyCells = 0;
let amountSum = 0;
const invalidAmountRows = [];
for (let i = 0; i < sampleData.length; i++) {
  const r = sampleData[i];
  const lineNumber = i + 2;
  for (const cell of r) {
    if (cell.trim() === "") sampleEmptyCells++;
  }
  const rawAmt = (r[3] ?? "").trim();
  if (rawAmt !== "") {
    const num = Number(rawAmt);
    if (Number.isFinite(num)) {
      amountSum += num;
    } else {
      invalidAmountRows.push({ line: lineNumber, id: r[0], raw: rawAmt });
    }
  }
}

const workText = await readFile(path.join(root, "fixtures/work-items.csv"), "utf8");
const workRows = parseCsv(workText);
const workData = workRows.slice(1);
const statusCounts = {};
let missingOwner = 0;
let missingDueDate = 0;
for (const r of workData) {
  const status = r[3];
  statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  if (!r[2]?.trim()) missingOwner++;
  if (!r[5]?.trim()) missingDueDate++;
}

console.log(
  JSON.stringify(
    {
      sampleCsv: {
        columns: sampleHeader,
        dataRowCount: sampleData.length,
        emptyCellCount: sampleEmptyCells,
        validAmountSum: Number(amountSum.toFixed(2)),
        invalidAmountRows,
      },
      workItemsCsv: {
        totalItems: workData.length,
        statusCounts,
        missingOwnerCount: missingOwner,
        missingDueDateCount: missingDueDate,
      },
    },
    null,
    2,
  ),
);
