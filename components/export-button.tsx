"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Floor, Unit, WindowRecord } from "@/lib/types";
import { checkFloor, type MeasurementWarning } from "@/lib/checks";
import { buildExportInput, countBlinds, localDateISO } from "@/lib/export/build-input";
import { deliverFile } from "@/lib/export/deliver";
import { createExportRecord, latestExport } from "@/lib/db";
import { formatExportDate, useExportHistory } from "@/lib/export/history";
import { diffExports } from "@/lib/export/diff";
import type { ExportDiff, WindowChange } from "@/lib/export/diff";
import type { ExportInput } from "@/lib/export/shared";
import { ExportHistorySheet } from "./export-history-sheet";

interface ExportButtonProps {
  projectName: string;
  floor: Floor;
  units: Unit[];
  windowsByUnit: Map<string, WindowRecord[]>;
  /** Called after a workbook is generated and recorded, so the floor can refresh. */
  onExported?: () => void;
}

/**
 * Exports the current floor to the factory .xlsx (see spec: Export). Loads
 * lib/export/exporter via dynamic import and disables itself if the module
 * or its exportFloorToBlob export isn't available in this build, rather than
 * crashing.
 *
 * Two things gate the export, shown together in one review sheet rather than
 * as consecutive prompts:
 *   - lib/checks.ts warnings (bay symmetry, implausible values)
 *   - what changed since this floor was last exported (lib/export/diff.ts)
 * Neither blocks: the sheet always offers "Export anyway".
 *
 * On success the ExportInput is snapshotted to the exports table, which is
 * what makes the next diff (and re-downloading this exact file) possible.
 */
export function ExportButton({
  projectName,
  floor,
  units,
  windowsByUnit,
  onExported,
}: ExportButtonProps) {
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [review, setReview] = useState<{
    warnings: MeasurementWarning[];
    diff: ExportDiff | null;
    /** Units with nothing measured that are not marked N/A. */
    empty: string[];
  } | null>(null);

  // Keyed on the pieces the export actually reads, not on floor object
  // identity: typing in the order-number field replaces the floor object
  // twice per keystroke, and rebuilding + diffing a 100-window input on each
  // was measurable lag. defaults/label only change in the Edit sheet.
  const input = useMemo(
    () => buildExportInput({ projectName, floor, units, windowsByUnit }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectName, floor.id, floor.label, floor.defaults, units, windowsByUnit]
  );
  const history = useExportHistory(floor.id, input);
  const unitOfWindow = useMemo(() => {
    const m = new Map<string, string>();
    for (const [unitId, ws] of windowsByUnit) for (const w of ws) m.set(w.id, unitId);
    return m;
  }, [windowsByUnit]);

  async function handleExportClick() {
    const exportableUnits = units.filter((u) => u.status !== "na");
    const totalWindows = exportableUnits.reduce(
      (sum, u) => sum + (windowsByUnit.get(u.id)?.length ?? 0),
      0
    );

    if (totalWindows === 0) {
      const proceed = window.confirm(
        "This floor has no windows yet. Export an empty file anyway?"
      );
      if (!proceed) return;
    }

    const warnings = checkFloor(
      exportableUnits.map((u) => ({ unit: u, windows: windowsByUnit.get(u.id) ?? [] })),
      floor.defaults
    );
    // The hook's diff is null while the history read is in flight; treating
    // that as "no changes" would skip the review sheet on a fast tap. Ask the
    // store directly when the hook hasn't resolved yet.
    let resolved = history.diff;
    if (resolved === null && history.loading) {
      const last = await latestExport(floor.id);
      if (last?.input) resolved = diffExports(last.input, input);
    }
    const diff = resolved && !resolved.identical ? resolved : null;

    // Units still empty go to the factory as nothing at all, and nothing on
    // the sheet says they are missing — so say it here, once, before it goes.
    const empty =
      totalWindows === 0
        ? []
        : exportableUnits.filter((u) => (windowsByUnit.get(u.id)?.length ?? 0) === 0).map((u) => u.number);

    if (warnings.length > 0 || diff || empty.length > 0) {
      setReview({ warnings, diff, empty });
      return;
    }

    void performExport();
  }

  async function performExport() {
    setBusy(true);
    try {
      const mod = await import("@/lib/export/exporter").catch(() => null);
      if (!mod || typeof mod.exportFloorToBlob !== "function") {
        setUnavailable(true);
        return;
      }

      // Re-stamp the date at the moment of export: the memoized input can be
      // hours old in a PWA left open overnight.
      const snapshot: ExportInput = { ...input, export_date: localDateISO() };
      const blob = await mod.exportFloorToBlob(snapshot);
      const filename =
        typeof mod.suggestedFilename === "function"
          ? mod.suggestedFilename({ project_name: projectName, floor_label: floor.label })
          : `${projectName} - ${floor.label}.xlsx`;

      // Record before delivering: the share sheet can be cancelled and we
      // can't tell, so the history says "Exported", never "Sent". Better a
      // recorded export the crew ignored than a sent file with no record.
      await createExportRecord({
        floor_id: floor.id,
        exported_at: new Date().toISOString(),
        filename,
        blind_count: countBlinds(snapshot),
        input: snapshot,
      });
      history.refresh();
      onExported?.();

      await deliverFile(blob, filename);
    } finally {
      setBusy(false);
    }
  }

  if (unavailable) {
    return (
      <button
        type="button"
        disabled
        className="min-h-12 rounded-lg bg-neutral-200 px-4 text-sm font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-600"
      >
        Export unavailable
      </button>
    );
  }

  return (
    <>
      {/* The "exported …" line takes a full row ABOVE the buttons (the bar
          wraps; basis-full + order-first). Stacked under Export it sat in
          a column narrower than its text and ran off the right edge of the
          bar, and its extra height stretched Done past the Export button
          (2026-09-15 UI check). */}
      {history.last && (
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="order-first min-w-0 basis-full truncate text-right text-[11px] leading-tight text-neutral-500 underline decoration-dotted underline-offset-2 dark:text-neutral-400"
        >
          Exported {formatExportDate(history.last.exported_at)}
          {history.summary ? ` · ${history.summary}` : ""}
        </button>
      )}
      {/* The loudest button on the Export screen, and it has to stay that
          way. It was a small dark button in the corner while the deficiency
          list below it had a full-width blue bar, so the eye went straight
          past the factory sheet to the wrong file — and the wrong file went
          out (2026-10-06: "Export is white and the deficiency export is blue
          and more obvious, so I clicked that one"). This is the export that
          builds the blinds; everything else on the screen is secondary to
          it. Named, not just "Export", so the two are never a coin toss. */}
      <button
        type="button"
        onClick={handleExportClick}
        disabled={busy}
        className="min-h-14 w-full rounded-xl bg-blue-600 px-5 text-base font-semibold text-white active:bg-blue-700 disabled:opacity-60"
      >
        {busy ? "Exporting…" : "Export measure sheet (.xlsx)"}
      </button>

      {historyOpen && (
        <ExportHistorySheet floorId={floor.id} onClose={() => setHistoryOpen(false)} />
      )}

      {review && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
          onClick={() => setReview(null)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-sm flex-col rounded-xl bg-white p-4 dark:bg-neutral-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 text-sm font-semibold">Review before exporting</div>

            <div className="mb-4 flex-1 overflow-y-auto">
              {review.diff && (
                <ChangeList diff={review.diff} since={history.last?.exported_at} />
              )}

              {review.empty.length > 0 && (
                <div className="mt-3 rounded-lg bg-neutral-100 px-3 py-2 text-sm text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200">
                  <b>
                    {review.empty.length} {review.empty.length === 1 ? "unit has" : "units have"} nothing
                    measured
                  </b>{" "}
                  and will not be on the sheet: {review.empty.slice(0, 12).join(", ")}
                  {review.empty.length > 12 && ` and ${review.empty.length - 12} more`}. Mark a unit N/A if
                  it has no blinds.
                </div>
              )}

              {review.warnings.length > 0 && (
                <>
                  <div className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Check these
                  </div>
                  {/* Neutral, and each one a way to its blind: a check is a
                      question, not a fault, and "open the blind named above"
                      was a dead end from inside this sheet. */}
                  <ul className="flex flex-col gap-1 text-sm text-neutral-800 dark:text-neutral-200">
                    {review.warnings.map((w) => {
                      const unitId = unitOfWindow.get(w.window_id);
                      const text = (
                        <span className="flex-1">
                          <b>Check:</b> {w.unit_number}-{w.tag} {w.message}
                        </span>
                      );
                      return (
                        <li key={w.window_id}>
                          {unitId ? (
                            <Link
                              href={`/project/${floor.project_id}/floor/${floor.id}/unit/${unitId}#w-${w.window_id}`}
                              className="flex min-h-11 items-center gap-2 rounded-lg bg-neutral-100 px-3 py-1.5 active:bg-neutral-200 dark:bg-neutral-800 dark:active:bg-neutral-700"
                            >
                              {text}
                              <span aria-hidden className="shrink-0 text-neutral-500">›</span>
                            </Link>
                          ) : (
                            <div className="rounded-lg bg-neutral-100 px-3 py-1.5 dark:bg-neutral-800">{text}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReview(null)}
                className="min-h-11 flex-1 rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setReview(null);
                  void performExport();
                }}
                className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-semibold text-white"
              >
                Export
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const KIND_MARK: Record<WindowChange["kind"], string> = {
  added: "+",
  removed: "−",
  changed: "•",
};

function ChangeList({ diff, since }: { diff: ExportDiff; since?: string }) {
  return (
    <>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
        Changed since {since ? formatExportDate(since) : "last export"}
      </div>

      {diff.floor.length > 0 && (
        <div className="mb-2 rounded-lg bg-amber-50 p-2 text-sm dark:bg-amber-950/40">
          <div className="mb-1 text-xs font-medium text-amber-900 dark:text-amber-200">
            Floor settings — these change every blind
          </div>
          <ul className="flex flex-col gap-0.5">
            {diff.floor.map((f) => (
              <li key={f.label} className="text-[13px] text-amber-900 dark:text-amber-200">
                {f.label}: {f.from} → {f.to}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="flex flex-col gap-1.5 text-sm">
        {diff.windows.map((w, i) => (
          <li key={`${w.unit_number}-${w.tag}-${w.kind}-${i}`}>
            <span className="font-medium">
              {KIND_MARK[w.kind]} {w.unit_number}
              {w.tag ? `-${w.tag}` : ""}
            </span>
            {w.kind === "added" && (
              <span className="text-neutral-500 dark:text-neutral-400"> added</span>
            )}
            {w.kind === "removed" && (
              <span className="text-neutral-500 dark:text-neutral-400"> no longer exported</span>
            )}
            {w.fields.length > 0 && (
              <ul className="ml-4 flex flex-col text-[13px] text-neutral-600 dark:text-neutral-400">
                {w.fields.map((f) => (
                  <li key={f.label}>
                    {f.label}: {f.from} → {f.to}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}


