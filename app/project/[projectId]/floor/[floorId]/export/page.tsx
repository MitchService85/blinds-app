"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { adoptLegacyIssues, getFloor, getProject, listDeficiencies, listFloors, listUnits, listWindows } from "@/lib/db";
import { deficiencyOpen } from "@/lib/issues";
import type { Deficiency, Floor, Project, Unit, WindowRecord } from "@/lib/types";
import { BackButton } from "@/components/back-button";
import Link from "next/link";
import { ExportButton } from "@/components/export-button";
import { Icon } from "@/components/icon";
import { deliverFile } from "@/lib/export/deliver";
import { localDateISO } from "@/lib/export/build-input";
import { countCovers, coverLabel, floorKind, isDrape } from "@/lib/covering";
import {
  buildDeficiencyRows,
  suggestedDeficiencyFilename,
  type DeficiencyFloor,
} from "@/lib/export/deficiencies";

interface FloorData {
  floor: Floor;
  units: Unit[];
  windowsByUnit: Map<string, WindowRecord[]>;
  /** Open problems on this floor's blinds, one entry each. */
  openIssues: Deficiency[];
}

async function loadFloorData(floor: Floor, deficiencies: Deficiency[]): Promise<FloorData> {
  const units = await listUnits(floor.id);
  const windowsByUnit = new Map<string, WindowRecord[]>();
  await Promise.all(units.map(async (u) => windowsByUnit.set(u.id, await listWindows(u.id))));
  const unitIds = new Set(units.map((u) => u.id));
  const openIssues = deficiencies.filter((d) => d.window_id && unitIds.has(d.unit_id) && deficiencyOpen(d));
  return { floor, units, windowsByUnit, openIssues };
}

function toDeficiencyFloor(d: FloorData): DeficiencyFloor {
  return {
    label: d.floor.label,
    units: d.units
      .filter((u) => u.status !== "na")
      .map((u) => ({
        number: u.number,
        sort_order: u.sort_order,
        // One entry per open problem: a blind with two (a cut, and later a
        // stain) is listed twice, each with its own correction.
        windows: (d.windowsByUnit.get(u.id) ?? []).flatMap((w) =>
          d.openIssues
            .filter((issue) => issue.window_id === w.id)
            .sort((a, b) => a.raised_at.localeCompare(b.raised_at))
            .map((issue) => ({
              tag_base: w.tag_base,
              tag_index: w.tag_index,
              widths: w.widths,
              height: w.height,
              height_right: w.height_right,
              drape: isDrape(w, d.floor.defaults),
              deduct: w.deduct,
              issue_note: issue.note,
              issue_fault: issue.fault ?? null,
              issue_recut: issue.recut === true,
              sort_order: w.sort_order,
            }))
        ),
      })),
  };
}

/**
 * Export options for a floor: the factory measure sheet (unchanged flow,
 * with its review and history) and the deficiency list, which can span
 * several floors because a walk-through usually covers more than one.
 */
export default function ExportPage() {
  const { projectId, floorId } = useParams<{ projectId: string; floorId: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [data, setData] = useState<Map<string, FloorData>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set([floorId]));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await adoptLegacyIssues().catch(() => 0);
      const [p, f, all, defs] = await Promise.all([
        getProject(projectId),
        getFloor(floorId),
        listFloors(projectId),
        listDeficiencies(projectId),
      ]);
      if (cancelled || !p || !f) return;
      setProject(p);
      setFloors(all);
      const loaded = await Promise.all(all.map((floor) => loadFloorData(floor, defs)));
      if (cancelled) return;
      setData(new Map(loaded.map((d) => [d.floor.id, d])));
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, floorId]);

  const current = data.get(floorId);

  const rows = useMemo(
    () =>
      buildDeficiencyRows(
        floors.filter((f) => selected.has(f.id)).map((f) => data.get(f.id)).filter((d): d is FloorData => !!d).map(toDeficiencyFloor)
      ),
    [floors, selected, data]
  );
  const { drapes } = current
    ? countCovers(
        current.units.filter((u) => u.status !== "na").flatMap((u) => current.windowsByUnit.get(u.id) ?? []),
        current.floor.defaults
      )
    : { drapes: 0 };
  const assumed = rows.filter((r) => r.assumed).length;

  /** What is on the chosen floors: "74 blinds · 3 drapes" on the file. */
  function coverCount(fs: Floor[]): string {
    const total = { blinds: 0, drapes: 0 };
    for (const f of fs) {
      const d = data.get(f.id);
      if (!d) continue;
      const live = d.units.filter((u) => u.status !== "na").flatMap((u) => d.windowsByUnit.get(u.id) ?? []);
      const c = countCovers(live, f.defaults);
      total.blinds += c.blinds;
      total.drapes += c.drapes;
    }
    return coverLabel(total);
  }

  function issueCount(f: Floor): number {
    const d = data.get(f.id);
    if (!d) return 0;
    const live = new Set(d.units.filter((u) => u.status !== "na").map((u) => u.id));
    return d.openIssues.filter((issue) => live.has(issue.unit_id)).length;
  }

  async function exportDeficiencies() {
    if (!project || rows.length === 0 || busy) return;
    setBusy(true);
    try {
      const mod = await import("@/lib/export/deficiencies-xlsx");
      const labels = floors.filter((f) => selected.has(f.id)).map((f) => f.label);
      const date = localDateISO();
      // Says on the file what the file is. Open deficiencies only means a room
      // measured BR1/BR2/BR3 with notes on the outer two shows BR1 and BR3
      // and no BR2 — which reads as an export that dropped blinds, and was
      // reported as one (44 Charles Batch 5, 2026-10-06).
      const picked = floors.filter((f) => selected.has(f.id));
      const flagged = picked.reduce((n, f) => n + issueCount(f), 0);
      const scope =
        `Open deficiencies only — ${flagged} across ${coverCount(picked)} on ${labels.join(", ")}. ` +
        `Anything with nothing wrong is left out, so tag numbers skip. ` +
        `This is not the factory measure sheet.`;
      const blob = await mod.deficienciesToBlob(
        rows,
        `${project.name} — deficiencies — ${labels.join(", ")} — ${date}`,
        scope
      );
      await deliverFile(blob, suggestedDeficiencyFilename(project.name, labels, date));
    } finally {
      setBusy(false);
    }
  }

  if (!project || !current) return <main className="p-4 text-sm text-neutral-500">Loading…</main>;

  return (
    <main className="flex flex-1 flex-col gap-6 p-4 pb-12">
      <header className="flex items-center gap-3">
        {/* The shared back arrow, like every other screen: press state on
            iOS, and a fixed destination. router.back() did nothing at all
            after a reload in the home-screen app, where there is no history
            to go back through. */}
        <BackButton href={`/project/${projectId}/floor/${floorId}`} label="Back to the floor" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">Export</h1>
          <div className="text-sm text-neutral-500">
            {project.name} · {current.floor.label}
          </div>
        </div>
      </header>

      {/* No factory sheet for a drapery floor: that workbook only knows blinds. */}
      {floorKind(current.floor.defaults) === "drapery" ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-300">
          Drapes don&apos;t go on the factory measure sheet. Order them from the Elite portal sheet.
        </p>
      ) : (
      <section className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-semibold">Factory measure sheet</h2>
        <p className="mt-1 mb-3 text-sm text-neutral-500">
          <b>This is the file the factory builds from.</b> Every blind on {current.floor.label} in
          their own format, one row per panel.
        </p>
        {drapes > 0 && (
          <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            {coverLabel({ blinds: 0, drapes })} on this floor {drapes === 1 ? "is" : "are"} not on this sheet. Order
            drapes from the Elite portal sheet below.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-y-2">
          <ExportButton
            projectName={project.name}
            floor={current.floor}
            units={current.units}
            windowsByUnit={current.windowsByUnit}
          />
        </div>
      </section>
      )}

      <section className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-semibold">Elite portal sheet</h2>
        <p className="mt-1 mb-3 text-sm text-neutral-500">
          Every blind and drape in the order Elite&apos;s order form asks for it, to type in or copy.
        </p>
        <Link
          href={`/project/${projectId}/floor/${floorId}/portal`}
          /* Blue only where there is no factory sheet above it: two equal blue
             buttons is how the wrong file went out (2026-10-06). */
          className={`flex min-h-14 w-full items-center justify-center rounded-xl text-base font-semibold ${
            floorKind(current.floor.defaults) === "drapery"
              ? "bg-blue-600 text-white active:bg-blue-700"
              : "border border-neutral-300 text-neutral-700 active:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:active:bg-neutral-900"
          }`}
        >
          Open portal sheet
        </Link>
      </section>

      <section className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-semibold">Deficiency list</h2>
        <p className="mt-1 mb-3 text-sm text-neutral-500">
          <b>Open deficiencies only</b>, not a measure sheet. Anything with nothing wrong is left
          out, so the tags skip (BR1 and BR3 with no BR2). One row per panel, with a column for
          the PM to approve and one for the factory. Bay notes that say left or right land on
          that panel.
        </p>
        <div className="flex flex-col gap-1">
          {floors.map((f) => {
            const n = issueCount(f);
            return (
              <label key={f.id} className="flex min-h-11 items-center gap-3 rounded-lg px-1">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={selected.has(f.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(f.id);
                    else next.delete(f.id);
                    setSelected(next);
                  }}
                />
                <span className="flex-1 text-sm">{f.label}</span>
                <span className="text-xs text-neutral-500">
                  {n === 0 ? "nothing open" : `${n} open deficienc${n === 1 ? "y" : "ies"}`}
                </span>
              </label>
            );
          })}
        </div>
        {assumed > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <Icon name="alert" size={14} />
            <span>
              {assumed} row{assumed === 1 ? "" : "s"} came from a bay note that named no side, so
              the correction is listed on both outer panels. Check those before sending.
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={() => void exportDeficiencies()}
          disabled={busy || rows.length === 0}
          /* Secondary on purpose — see components/export-button.tsx. A blue
             bar here outshouted the factory sheet and got exported instead. */
          className="mt-3 min-h-14 w-full rounded-xl border border-neutral-300 text-base font-semibold text-neutral-700 active:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:active:bg-neutral-900"
        >
          {busy ? "Building…" : rows.length === 0 ? "No deficiencies to export" : `Export deficiency list — ${rows.length} row${rows.length === 1 ? "" : "s"} (.xlsx)`}
        </button>
      </section>
    </main>
  );
}
