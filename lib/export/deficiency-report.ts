// The deficiency REPORT: every deficiency on a job, fixed and open, with how
// each one was handled — the file to put in front of the factory ("here is
// everything that was wrong and what we did about it", Mitch, 2026-12-08).
//
// Not the punch list in deficiencies.ts. That one is the to-do: open
// deficiencies only, one row per panel, with blank columns for the PM and the
// factory to fill in. This one is the record: one row per deficiency, nothing
// left out because it has been fixed.
//
// Pure — no ExcelJS here (see deficiency-report-xlsx.ts).
import { floorToEighth, formatFraction } from "../fractions";
import { inWalkOrder, isCrewIssue } from "../issues";
import type { Deficiency, FixBatch, FixItem, Floor, Unit, WindowRecord } from "../types";
import { isDrape, markedTag } from "../covering";

export interface ReportInput {
  /** In the order they should be listed. */
  floors: (Pick<Floor, "id" | "label"> & { defaults?: Floor["defaults"] })[];
  units: Pick<Unit, "id" | "floor_id" | "number" | "sort_order" | "deleted">[];
  windows: Pick<WindowRecord, "id" | "unit_id" | "tag_base" | "tag_index" | "widths" | "height" | "height_right" | "portal_override" | "sort_order" | "deleted">[];
  deficiencies: Deficiency[];
  fixItems: Pick<FixItem, "deficiency_id" | "batch_id" | "status" | "fix_note" | "deleted">[];
  batches: Pick<FixBatch, "id" | "name">[];
}

export interface ReportRow {
  floor: string;
  unit: string;
  /** "LR1", "Whole unit", or "Removed blind" when the blind was since deleted. */
  blind: string;
  /** "28 3/4 + 60 + 28 3/4 × 84" — every panel, as ordered. "" off a blind. */
  size: string;
  deficiency: string;
  /** "Factory error", "Measure error" or "". */
  cause: string;
  recut: boolean;
  /** "Crew", or "PM · Anthony". */
  reported_by: string;
  /** "2026-10-19" — a date a spreadsheet can sort. */
  reported: string;
  /** "Fixed", "Open", or "Open — Needs remake" when a batch could not fix it. */
  status: string;
  fixed: string;
  /** What was done. "" when it was ticked fixed with nothing written. */
  handled: string;
  /** The deficiency batch it was worked in, if any. */
  batch: string;
  open: boolean;
}

export const CAUSE_LABEL = { factory: "Factory error", measure: "Measure error" } as const;

/** Local calendar day of a timestamp, as YYYY-MM-DD. */
export function reportDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function sizeOf(w: Pick<WindowRecord, "widths" | "height" | "height_right">, drape: boolean): string {
  const widths = w.widths.map((x) => formatFraction(floorToEighth(x))).join(" + ");
  const right = drape && w.height_right ? ` / ${formatFraction(floorToEighth(w.height_right))}` : "";
  return `${widths} × ${formatFraction(floorToEighth(w.height))}${right}`;
}

/**
 * One row per deficiency: floor by floor, unit by unit as the floor lists
 * them, blind by blind as they hang.
 */
export function buildReportRows(input: ReportInput): ReportRow[] {
  const windowsById = new Map(input.windows.map((w) => [w.id, w]));
  const batchName = new Map(input.batches.map((b) => [b.id, b.name]));
  // The batch entry for a deficiency: where it was worked, and the note
  // written there when the deficiency itself carries none.
  const itemFor = new Map<string, (typeof input.fixItems)[number]>();
  for (const item of input.fixItems) {
    if (item.deleted || !item.deficiency_id) continue;
    const seen = itemFor.get(item.deficiency_id);
    // A fixed entry says more than an open one from an earlier batch.
    if (!seen || (seen.status !== "fixed" && item.status === "fixed")) itemFor.set(item.deficiency_id, item);
  }
  const byUnit = new Map<string, Deficiency[]>();
  for (const d of input.deficiencies) {
    if (d.deleted) continue;
    const list = byUnit.get(d.unit_id) ?? [];
    list.push(d);
    byUnit.set(d.unit_id, list);
  }

  const rows: ReportRow[] = [];
  for (const floor of input.floors) {
    const units = input.units
      .filter((u) => u.floor_id === floor.id && !u.deleted)
      .sort((a, b) => a.sort_order - b.sort_order || a.number.localeCompare(b.number, undefined, { numeric: true }));
    for (const unit of units) {
      const own = byUnit.get(unit.id);
      if (!own) continue;
      for (const d of inWalkOrder(own, (id) => windowsById.get(id)?.sort_order)) {
        const w = d.window_id ? windowsById.get(d.window_id) : undefined;
        const live = w && !w.deleted ? w : undefined;
        const item = itemFor.get(d.id);
        const fixed = d.status === "resolved";
        const cant = !fixed && item?.status === "cant" ? item.fix_note.trim() : "";
        rows.push({
          floor: floor.label,
          unit: unit.number,
          blind: !d.window_id ? "Whole unit" : live ? markedTag(live, floor.defaults) : "Removed blind",
          size: live ? sizeOf(live, isDrape(live, floor.defaults)) : "",
          deficiency: d.note.trim(),
          cause: d.fault ? CAUSE_LABEL[d.fault] : "",
          recut: Boolean(d.recut),
          reported_by: isCrewIssue(d) ? "Crew" : `PM · ${d.raised_by.trim() || "PM"}`,
          reported: reportDay(d.raised_at),
          status: fixed ? "Fixed" : cant ? `Open — ${cant}` : item?.status === "cant" ? "Open — could not fix on site" : "Open",
          fixed: fixed ? reportDay(d.resolved_at) : "",
          handled: fixed ? (d.fix_note ?? "").trim() || (item?.status === "fixed" ? item.fix_note.trim() : "") : "",
          batch: item ? (batchName.get(item.batch_id) ?? "") : "",
          open: !fixed,
        });
      }
    }
  }
  return rows;
}

export interface ReportSummary {
  total: number;
  fixed: number;
  open: number;
  factory: number;
  measure: number;
  recut: number;
}

export function summarize(rows: ReportRow[]): ReportSummary {
  return {
    total: rows.length,
    fixed: rows.filter((r) => !r.open).length,
    open: rows.filter((r) => r.open).length,
    factory: rows.filter((r) => r.cause === CAUSE_LABEL.factory).length,
    measure: rows.filter((r) => r.cause === CAUSE_LABEL.measure).length,
    recut: rows.filter((r) => r.recut).length,
  };
}

/** The lines under the title: what the file holds, in words and counts. */
export function summaryLines(s: ReportSummary): string[] {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const lines = [`${n(s.total, "deficiency", "deficiencies")}: ${s.fixed} fixed, ${s.open} open.`];
  const causes = [
    s.factory > 0 ? n(s.factory, "factory error", "factory errors") : "",
    s.measure > 0 ? n(s.measure, "measure error", "measure errors") : "",
    s.recut > 0 ? `${n(s.recut, "recut", "recuts")} needed` : "",
  ].filter(Boolean);
  if (causes.length > 0) lines.push(causes.join(" · "));
  return lines;
}

export const REPORT_HEADERS = [
  "Floor",
  "Unit",
  "Blind",
  "Size (W × H)",
  "Deficiency",
  "Cause",
  "Recut",
  "Reported by",
  "Reported",
  "Status",
  "Fixed",
  "What was done",
  "Batch",
] as const;

export function reportCells(r: ReportRow): string[] {
  return [
    r.floor, r.unit, r.blind, r.size, r.deficiency || "(no note)", r.cause, r.recut ? "yes" : "",
    r.reported_by, r.reported, r.status, r.fixed, r.handled, r.batch,
  ];
}

export type ReportScope = "all" | "factory";

/** "all" is everything; "factory" keeps only what is marked a factory error. */
export function scopeRows(rows: ReportRow[], scope: ReportScope): ReportRow[] {
  return scope === "factory" ? rows.filter((r) => r.cause === CAUSE_LABEL.factory) : rows;
}

export function suggestedReportFilename(projectName: string, date: string, scope: ReportScope = "all"): string {
  const what = scope === "factory" ? "Factory errors" : "Deficiency report";
  return `${projectName} - ${what} - ${date}.xlsx`.replace(/[\\/:*?"<>|]+/g, "-");
}
