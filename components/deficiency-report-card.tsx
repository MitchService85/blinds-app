"use client";

import { useState } from "react";
import {
  adoptLegacyIssues,
  listDeficiencies,
  listFixBatches,
  listFloors,
  listProjectFixItems,
  listUnits,
  listWindows,
} from "@/lib/db";
import { localDateISO } from "@/lib/export/build-input";
import { deliverFile } from "@/lib/export/deliver";
import {
  buildReportRows,
  scopeRows,
  suggestedReportFilename,
  summarize,
  summaryLines,
  type ReportScope,
} from "@/lib/export/deficiency-report";
import type { Unit, WindowRecord } from "@/lib/types";

/**
 * The whole job's deficiencies as one spreadsheet — fixed and open, each with
 * what was done about it. The floor's Export screen already makes the punch
 * list (open ones only, for the factory to act on); this is the record of how
 * everything was handled, which is what gets asked for once the fixing is
 * mostly done.
 *
 * Hidden on a job with no deficiencies at all.
 */
export function DeficiencyReportCard({
  projectId,
  projectName,
  count,
}: {
  projectId: string;
  projectName: string;
  /** Deficiencies on the job, fixed ones included. */
  count: number;
}) {
  const [factoryOnly, setFactoryOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (count === 0) return null;

  async function handleExport() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await adoptLegacyIssues().catch(() => 0);
      const [floors, deficiencies, fixItems, batches] = await Promise.all([
        listFloors(projectId),
        listDeficiencies(projectId),
        listProjectFixItems(projectId),
        listFixBatches(projectId),
      ]);
      const units: Unit[] = (await Promise.all(floors.map((f) => listUnits(f.id)))).flat();
      // Only the units a deficiency is on need their blinds read.
      const flagged = new Set(deficiencies.map((d) => d.unit_id));
      const windows: WindowRecord[] = (
        await Promise.all(units.filter((u) => flagged.has(u.id)).map((u) => listWindows(u.id)))
      ).flat();

      const all = buildReportRows({ floors, units, windows, deficiencies, fixItems, batches });
      const scope: ReportScope = factoryOnly ? "factory" : "all";
      const rows = scopeRows(all, scope);
      if (rows.length === 0) {
        setMessage(
          factoryOnly
            ? "No deficiency on this job is marked Factory error. Untick the box to export them all."
            : "Nothing to export."
        );
        return;
      }
      const date = localDateISO();
      const summary = summaryLines(summarize(rows));
      if (factoryOnly) {
        summary.push(
          `Factory errors only — ${rows.length} of the ${all.length} deficiencies on this job. The rest are left out.`
        );
      }
      const mod = await import("@/lib/export/deficiency-report-xlsx");
      const blob = await mod.deficiencyReportToBlob(
        rows,
        `${projectName} — ${factoryOnly ? "factory errors" : "deficiency report"} — ${date}`,
        summary
      );
      await deliverFile(blob, suggestedReportFilename(projectName, date, scope));
      const s = summarize(rows);
      // Said here, not on the file: a blank "What was done" is ours to fill
      // in (Edit › on the fixed deficiency), not something to tell the factory.
      const unsaid = rows.filter((r) => !r.open && !r.handled).length;
      setMessage(
        `Exported ${s.total} — ${s.fixed} fixed, ${s.open} open.` +
          (unsaid > 0
            ? ` ${unsaid} of the fixed have nothing written under “What was done” — open the blind and tap Edit › on it to add it.`
            : "")
      );
    } catch {
      setMessage("Couldn't make the report. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-neutral-500">Deficiency report</h2>
      <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="text-sm text-neutral-600 dark:text-neutral-300">
          Every deficiency on this job, fixed and open, with what was done — one spreadsheet to send the
          factory or the PM.
        </div>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={factoryOnly}
            onChange={(e) => {
              setFactoryOnly(e.target.checked);
              setMessage(null);
            }}
          />
          <span className="text-sm">
            Factory errors only <span className="text-neutral-500">(leaves out measure errors and unmarked ones)</span>
          </span>
        </label>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={busy}
          className="min-h-11 w-full rounded-lg bg-neutral-800 text-sm font-medium text-white active:bg-neutral-700 disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900"
        >
          {busy ? "Making the report…" : `Export deficiency report (.xlsx) — ${count}`}
        </button>
        {message && (
          <div role="status" className="text-sm text-neutral-600 dark:text-neutral-300">
            {message}
          </div>
        )}
      </div>
    </section>
  );
}
