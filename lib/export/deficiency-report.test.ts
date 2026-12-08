import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  buildReportRows,
  REPORT_HEADERS,
  reportDay,
  scopeRows,
  suggestedReportFilename,
  summarize,
  summaryLines,
  type ReportInput,
} from "./deficiency-report";
import { deficiencyReportToBlob } from "./deficiency-report-xlsx";
import type { Deficiency } from "../types";

const def = (patch: Partial<Deficiency>): Deficiency => ({
  id: "d", updated_at: "", deleted: false, project_id: "p", unit_id: "u1", window_id: "w1", share_id: null,
  note: "", raised_by: "Crew", raised_at: "2026-10-19T14:00:00", status: "open", resolved_at: null,
  fault: null, recut: false, fix_note: "", ...patch,
});

const input = (deficiencies: Deficiency[], more: Partial<ReportInput> = {}): ReportInput => ({
  floors: [{ id: "f8", label: "Level 8" }, { id: "f9", label: "Level 9" }],
  units: [
    { id: "u2", floor_id: "f8", number: "802", sort_order: 1, deleted: false },
    { id: "u1", floor_id: "f8", number: "801", sort_order: 0, deleted: false },
    { id: "u3", floor_id: "f9", number: "901", sort_order: 0, deleted: false },
  ],
  windows: [
    { id: "w1", unit_id: "u1", tag_base: "LR", tag_index: 0, widths: [460, 848, 460], height: 1344, sort_order: 0, deleted: false },
    { id: "w2", unit_id: "u1", tag_base: "BR", tag_index: 1, widths: [601], height: 928, sort_order: 1, deleted: false },
    { id: "w3", unit_id: "u3", tag_base: "BR", tag_index: 0, widths: [640], height: 928, sort_order: 0, deleted: true },
  ],
  deficiencies,
  fixItems: [],
  batches: [],
  ...more,
});

describe("buildReportRows", () => {
  it("lists fixed and open alike, with what was done", () => {
    const rows = buildReportRows(
      input([
        def({ id: "a", note: "Right side no deduction", fault: "factory", recut: true, status: "resolved", resolved_at: "2026-10-23T15:00:00", fix_note: "New blind installed" }),
        def({ id: "b", window_id: "w2", note: "stain on blind" }),
      ])
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      floor: "Level 8", unit: "801", blind: "LR", size: "28 3/4 + 53 + 28 3/4 × 84",
      deficiency: "Right side no deduction", cause: "Factory error", recut: true, reported_by: "Crew",
      reported: "2026-10-19", status: "Fixed", fixed: "2026-10-23", handled: "New blind installed", open: false,
    });
    // 601 sixteenths is 37 9/16: sizes read as ordered, down to the eighth.
    expect(rows[1]).toMatchObject({ blind: "BR1", size: "37 1/2 × 58", status: "Open", fixed: "", handled: "", open: true });
  });

  it("goes floor by floor, unit by unit, blind by blind, oldest first on a blind", () => {
    const rows = buildReportRows(
      input([
        def({ id: "z", unit_id: "u3", window_id: null, note: "whole unit" }),
        def({ id: "y", unit_id: "u1", window_id: "w2", note: "second blind" }),
        def({ id: "x", unit_id: "u1", window_id: "w1", note: "later", raised_at: "2026-10-20T10:00:00" }),
        def({ id: "w", unit_id: "u1", window_id: "w1", note: "earlier", raised_at: "2026-10-19T10:00:00" }),
        def({ id: "v", unit_id: "u2", window_id: null, note: "802" }),
      ])
    );
    expect(rows.map((r) => r.deficiency)).toEqual(["earlier", "later", "second blind", "802", "whole unit"]);
    expect(rows[4]).toMatchObject({ floor: "Level 9", blind: "Whole unit", size: "" });
  });

  it("names a PM's report, and a blind since deleted", () => {
    const rows = buildReportRows(
      input([def({ unit_id: "u3", window_id: "w3", share_id: "s", raised_by: "Anthony", note: "chain too short" })])
    );
    expect(rows[0]).toMatchObject({ reported_by: "PM · Anthony", blind: "Removed blind", size: "" });
  });

  it("takes the batch's note when the deficiency has none, and names the batch", () => {
    const rows = buildReportRows(
      input(
        [
          def({ id: "a", status: "resolved", resolved_at: "2026-10-23T15:00:00" }),
          def({ id: "b", window_id: "w2" }),
        ],
        {
          fixItems: [
            { deficiency_id: "a", batch_id: "b4", status: "fixed", fix_note: "Shimmed", deleted: false },
            { deficiency_id: "b", batch_id: "b4", status: "cant", fix_note: "Needs remake", deleted: false },
          ],
          batches: [{ id: "b4", name: "Batch 4 fixes" }],
        }
      )
    );
    expect(rows[0]).toMatchObject({ handled: "Shimmed", batch: "Batch 4 fixes" });
    expect(rows[1]).toMatchObject({ status: "Open — Needs remake", batch: "Batch 4 fixes", open: true });
  });

  it("leaves out deleted deficiencies and deleted units", () => {
    const rows = buildReportRows(
      input([def({ id: "a", deleted: true }), def({ id: "b", unit_id: "gone" }), def({ id: "c", note: "kept" })])
    );
    expect(rows.map((r) => r.deficiency)).toEqual(["kept"]);
  });
});

describe("summary, scope and filename", () => {
  const rows = buildReportRows(
    input([
      def({ id: "a", fault: "factory", recut: true, status: "resolved", resolved_at: "2026-10-23T15:00:00" }),
      def({ id: "b", window_id: "w2", fault: "measure" }),
      def({ id: "c", unit_id: "u2", window_id: null }),
    ])
  );
  it("counts what the file holds", () => {
    expect(summarize(rows)).toEqual({ total: 3, fixed: 1, open: 2, factory: 1, measure: 1, recut: 1 });
    expect(summaryLines(summarize(rows))).toEqual([
      "3 deficiencies: 1 fixed, 2 open.",
      "1 factory error · 1 measure error · 1 recut needed",
    ]);
    expect(summaryLines({ total: 9, fixed: 9, open: 0, factory: 2, measure: 3, recut: 0 })[1]).toBe(
      "2 factory errors · 3 measure errors"
    );
  });
  it("can keep only the factory's errors", () => {
    expect(scopeRows(rows, "factory")).toHaveLength(1);
    expect(scopeRows(rows, "all")).toHaveLength(3);
  });
  it("names the file for what it is", () => {
    expect(suggestedReportFilename("Arbour House: 15", "2026-12-08")).toBe("Arbour House- 15 - Deficiency report - 2026-12-08.xlsx");
    expect(suggestedReportFilename("Arbour", "2026-12-08", "factory")).toBe("Arbour - Factory errors - 2026-12-08.xlsx");
  });
  it("reads a day off a timestamp, and nothing off nothing", () => {
    expect(reportDay("2026-10-19T14:00:00")).toBe("2026-10-19");
    expect(reportDay(null)).toBe("");
    expect(reportDay("not a date")).toBe("");
  });
});

describe("deficiencyReportToBlob", () => {
  it("writes title, summary, header and one text row per deficiency", async () => {
    const rows = buildReportRows(
      input([
        def({ id: "a", note: "Right side no deduction", status: "resolved", resolved_at: "2026-10-23T15:00:00", fix_note: "Shimmed" }),
        def({ id: "b", window_id: "w2" }),
      ])
    );
    const blob = await deficiencyReportToBlob(rows, "Arbour — deficiency report", summaryLines(summarize(rows)));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const ws = wb.getWorksheet("Deficiency report")!;
    expect(ws.getRow(1).getCell(1).value).toBe("Arbour — deficiency report");
    expect(ws.getRow(2).getCell(1).value).toBe("2 deficiencies: 1 fixed, 1 open.");
    expect(ws.getRow(4).values).toEqual([undefined, ...REPORT_HEADERS]);
    expect(ws.getRow(5).getCell(4).value).toBe("28 3/4 + 53 + 28 3/4 × 84");
    expect(ws.getRow(5).getCell(4).numFmt).toBe("@");
    expect(ws.getRow(5).getCell(11).value).toBe("2026-10-23"); // text, not a date serial
    expect(ws.getRow(5).getCell(12).value).toBe("Shimmed");
    expect(ws.getRow(6).getCell(5).value).toBe("(no note)");
    expect(ws.getRow(6).getCell(10).value).toBe("Open");
    expect(ws.rowCount).toBe(6);
  });
});
