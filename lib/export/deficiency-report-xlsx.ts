// Workbook writer for the deficiency report. Loaded by dynamic import so
// ExcelJS stays out of the page bundle (same split as deficiencies-xlsx.ts).
import ExcelJS from "exceljs";
import { REPORT_HEADERS, reportCells, type ReportRow } from "./deficiency-report";

const WIDTHS = [12, 8, 11, 24, 42, 14, 7, 14, 11, 22, 11, 38, 18];
/** Columns whose text is a sentence and should wrap rather than run off. */
const WRAPPED = new Set([4, 5, 12]);

export async function deficiencyReportToBlob(
  rows: ReportRow[],
  title: string,
  /** What the file holds, under the title: counts, and what was left out. */
  summary: string[] = []
): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Deficiency report");
  ws.addRow([title]).font = { bold: true, size: 12 };
  for (const line of summary) ws.addRow([line]).font = { color: { argb: "FF555555" } };
  ws.addRow([]);
  const header = ws.addRow([...REPORT_HEADERS]);
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDEDED" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FF999999" } } };
  });
  for (const r of rows) {
    const row = ws.addRow(reportCells(r));
    row.alignment = { vertical: "top" };
    row.eachCell((cell, col) => {
      // Text on purpose: "28 3/4" and "2026-10-19" must never be re-read as
      // a date or a number by whatever opens this.
      cell.numFmt = "@";
      if (WRAPPED.has(col)) cell.alignment = { vertical: "top", wrapText: true };
    });
    // Still open is the part to act on: mark it so it is found without
    // reading down the Status column.
    if (r.open) {
      row.getCell(10).font = { bold: true, color: { argb: "FF9A5B00" } };
      row.getCell(10).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF3D6" } };
    }
  }
  ws.columns.forEach((col, i) => {
    col.width = WIDTHS[i] ?? 12;
  });
  ws.views = [{ state: "frozen", ySplit: header.number }];
  // Filter arrows on the header: "factory errors only", "still open", one floor.
  ws.autoFilter = {
    from: { row: header.number, column: 1 },
    to: { row: header.number + rows.length, column: REPORT_HEADERS.length },
  };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
