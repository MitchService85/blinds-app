"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { createFloor, duplicateFloor, getProject, listFloors, listUnits, listWindows, updateProject } from "@/lib/db";
import { nextFloorLabel } from "@/lib/floor-copy";
import { Icon } from "@/components/icon";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";
import type { Floor, FloorDefaults, Project } from "@/lib/types";
import { TagChipEditor } from "@/components/tag-chip-editor";
import { FloorDefaultsForm } from "@/components/floor-defaults-form";
import { MoneyCard } from "@/components/money-card";
import { TripLog } from "@/components/trip-log";
import { PmAccessCard } from "@/components/pm-access-card";
import { DeficiencyList } from "@/components/deficiency-list";
import { FixBatchesCard } from "@/components/fix-batches-card";
import { DeficiencyReportCard } from "@/components/deficiency-report-card";
import { listDeficiencies, setDeficiencyStatus } from "@/lib/db";
import { deficiencyOpen, isCrewIssue } from "@/lib/issues";
import { windowTagLabel } from "@/lib/export/shared";
import type { Deficiency } from "@/lib/types";
import { floorKind, startFloorDefaults } from "@/lib/covering";
import { FloorKindPicker } from "@/components/floor-kind-picker";
import { BackButton } from "@/components/back-button";
import { readPref, writePref } from "@/lib/local-pref";
import { recallScreen, rememberScreen } from "@/lib/screen-cache";
import { useRemoteVersion } from "@/lib/sync-events";

interface FloorRow {
  floor: Floor;
  done: number;
  total: number;
}

/**
 * The floor's note, or "" when there isn't one. `extra_note` is required on
 * the type but can arrive undefined from a phone on a bundle older than the
 * field, and a whitespace-only note is not a note — neither should light the
 * badge up.
 */
function floorNote(floor: Floor): string {
  const d = floor.defaults;
  return [d?.extra_note, d?.mixed ? d.drapery?.extra_note : ""]
    .map((n) => (n ?? "").trim())
    .filter(Boolean)
    .join(" · ");
}

/** Pure data load (no state writes) so both the mount effect and the
 * post-mutation refresh handler below can share it without the effect
 * calling out to a component-level function that sets state itself. */
async function loadProjectData(projectId: string): Promise<{ project: Project | null; floors: FloorRow[] }> {
  const p = await getProject(projectId);
  if (!p) return { project: null, floors: [] };
  const fs = await listFloors(projectId);
  const rows: FloorRow[] = [];
  for (const floor of fs) {
    const units = await listUnits(floor.id);
    const relevant = units.filter((u) => u.status !== "na");
    rows.push({
      floor,
      done: relevant.filter((u) => u.status === "done").length,
      total: relevant.length,
    });
  }
  return { project: p, floors: rows };
}

/** The job page as last drawn — see lib/screen-cache. */
interface JobScreen {
  project: Project;
  floors: FloorRow[];
  deficiencies: Deficiency[];
  unitNumbers: Map<string, string>;
  windowLabels: Map<string, string>;
}

/** Whether the Business section is open — per phone, across every job. */
const BUSINESS_OPEN_KEY = "measure:job:business-open";
const subscribeNever = () => () => {};
const readBusinessOpen = () => readPref(BUSINESS_OPEN_KEY);
const businessUnknown = () => null;

const REMOTE_TABLES_JOB = ["projects", "floors", "units", "windows", "deficiencies"] as const;

export default function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // What this job showed last time, so Back draws it at once — see
  // lib/screen-cache.
  const screenKey = `job:${projectId}`;
  const [remembered] = useState(() => recallScreen<JobScreen>(screenKey));
  const [project, setProject] = useState<Project | null>(remembered?.project ?? null);
  const [floors, setFloors] = useState<FloorRow[]>(remembered?.floors ?? []);
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newDefaults, setNewDefaults] = useState<FloorDefaults | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingInfo, setEditingInfo] = useState(false);
  const [deficiencies, setDeficiencies] = useState<Deficiency[]>(remembered?.deficiencies ?? []);
  // "1405 · Batch 4" and "LR1", so a PM's deficiency says which blind on
  // which floor without opening anything.
  const [unitNumbers, setUnitNumbers] = useState<Map<string, string>>(remembered?.unitNumbers ?? new Map());
  const [windowLabels, setWindowLabels] = useState<Map<string, string>>(remembered?.windowLabels ?? new Map());
  const [tripsVersion, setTripsVersion] = useState(0);
  const [editingTags, setEditingTags] = useState(false);
  const remote = useRemoteVersion(REMOTE_TABLES_JOB);
  // Stored choice, overridden by a tap this visit (the store isn't watched).
  const storedBusiness = useSyncExternalStore(subscribeNever, readBusinessOpen, businessUnknown);
  const [businessTapped, setBusinessTapped] = useState<boolean | null>(null);
  const businessOpen = businessTapped ?? storedBusiness === "1";

  useEffect(() => {
    if (project) rememberScreen<JobScreen>(screenKey, { project, floors, deficiencies, unitNumbers, windowLabels });
  }, [screenKey, project, floors, deficiencies, unitNumbers, windowLabels]);

  function toggleBusiness() {
    const next = !businessOpen;
    setBusinessTapped(next);
    writePref(BUSINESS_OPEN_KEY, next ? "1" : "0");
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [ds, fs] = await Promise.all([listDeficiencies(projectId), listFloors(projectId)]);
      const numbers = new Map<string, string>();
      const labels = new Map<string, string>();
      // Only the units a PM deficiency is on need their blinds read.
      const pmUnits = new Set(ds.filter((d) => deficiencyOpen(d) && !isCrewIssue(d)).map((d) => d.unit_id));
      for (const f of fs) {
        for (const u of await listUnits(f.id)) {
          numbers.set(u.id, `${u.number} · ${f.label}`);
          if (pmUnits.has(u.id)) for (const w of await listWindows(u.id)) labels.set(w.id, windowTagLabel(w));
        }
      }
      if (cancelled) return;
      setDeficiencies(ds);
      setUnitNumbers(numbers);
      setWindowLabels(labels);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, remote]);

  const [fixedHere, setFixedHere] = useState<Set<string>>(new Set());
  // Bumped after a fix here so the batches card recounts what is open.
  const [fixesVersion, setFixesVersion] = useState(0);
  async function handleDeficiency(id: string, status: Deficiency["status"]) {
    await setDeficiencyStatus(id, status);
    if (status === "resolved") setFixedHere((prev) => new Set(prev).add(id));
    setDeficiencies(await listDeficiencies(projectId));
    setFixesVersion((v) => v + 1);
    triggerSyncIfAvailable();
  }

  async function refresh() {
    const { project: p, floors: rows } = await loadProjectData(projectId);
    if (p) setProject(p);
    setFloors(rows);
  }

  useEffect(() => {
    (async () => {
      const { project: p, floors: rows } = await loadProjectData(projectId);
      if (p) setProject(p);
      setFloors(rows);
    })();
  }, [projectId, remote]);

  async function handleAddFloor() {
    if (!newLabel.trim() || !newDefaults || saving) return;
    setSaving(true);
    try {
      await createFloor({ project_id: projectId, label: newLabel.trim(), defaults: newDefaults });
      setNewLabel("");
      setNewDefaults(null);
      setAdding(false);
      await refresh();
    } finally {
      setSaving(false);
    }
  }

  const [duplicating, setDuplicating] = useState(false);

  /** Copy a floor's defaults, units and measurements under a new label —
   * towers repeat, and nobody should type 115 windows twice. */
  async function handleDuplicateFloor(floorId: string, label: string) {
    if (duplicating) return;
    const suggested = nextFloorLabel(label, floors.map((f) => f.floor.label));
    const newLabel = window.prompt(`Copy "${label}" as a new floor named:`, suggested)?.trim();
    if (!newLabel) return;
    if (floors.some((f) => f.floor.label.trim().toLowerCase() === newLabel.toLowerCase())) {
      window.alert(`There is already a floor called "${newLabel}".`);
      return;
    }
    setDuplicating(true);
    try {
      await duplicateFloor(floorId, newLabel);
      await refresh();
      triggerSyncIfAvailable();
    } finally {
      setDuplicating(false);
    }
  }

  async function handleChipsChange(chips: string[]) {
    if (!project) return;
    const updated = await updateProject(project.id, { tag_chips: chips });
    setProject(updated);
  }

  if (!project) return <main className="p-4 text-sm text-neutral-500">Loading…</main>;

  // The PM's open ones; the crew's own show on their units and in a
  // deficiency batch. Counted once, so the heading can never say (0) over
  // an empty list again.
  const pmOpen = deficiencies.filter((d) => deficiencyOpen(d) && !isCrewIssue(d));
  // Rows marked fixed on this visit stay, as "✓ Fixed" with a way back: one
  // tap used to make the row vanish with no undo, while the PM's own page
  // already said it was fixed.
  const pmShown = deficiencies.filter((d) => !isCrewIssue(d) && (deficiencyOpen(d) || fixedHere.has(d.id)));

  /** Both fields in one write — two racing read-modify-write patches can
   * clobber each other (same lesson as the floor's order/trips fields). */
  async function handleInfoChange(name: string, address: string) {
    if (!project) return;
    setProject({ ...project, name, address });
    // Deliberately not reading the write result back into state: it is a
    // keystroke stale by the time it resolves, and setting it reverts the
    // controlled inputs mid-typing (dropped characters, broken autocorrect).
    await updateProject(project.id, { name, address });
  }

  return (
    <main className="flex flex-1 flex-col gap-6 p-4 pb-10">
      <header className="flex items-center gap-3">
        <BackButton href="/" label="Back to all jobs" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold break-words">{project.name}</h1>
          <div className="text-sm text-neutral-500">{project.address}</div>
        </div>
        <button
          type="button"
          onClick={() => setEditingInfo((v) => !v)}
          className="-mr-2 flex min-h-11 shrink-0 items-center px-2 text-sm text-blue-600"
        >
          {editingInfo ? "Done" : "Edit"}
        </button>
      </header>

      {editingInfo && (
        <section className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <label>
            <span className="mb-1 block text-sm text-neutral-500">Project name</span>
            <input
              value={project.name}
              onChange={(e) => handleInfoChange(e.target.value, project.address)}
              className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
            />
            <span className="mt-1 block text-xs text-neutral-500">
              Used in the export: “{project.name || "Project"} - Floor.xlsx”
            </span>
          </label>
          <label>
            <span className="mb-1 block text-sm text-neutral-500">Address</span>
            <input
              value={project.address}
              onChange={(e) => handleInfoChange(project.name, e.target.value)}
              className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold text-neutral-500">Floors / batches</h2>
        <div className="flex flex-col gap-2">
          {floors.map(({ floor, done, total }) => (
            <div
              key={floor.id}
              className="flex min-h-14 items-stretch rounded-xl border border-neutral-200 dark:border-neutral-800"
            >
              <Link
                href={`/project/${projectId}/floor/${floor.id}`}
                className="flex min-w-0 flex-1 items-center justify-between rounded-l-xl p-4 active:bg-neutral-50 dark:active:bg-neutral-900"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{floor.label}</span>
                  {/* Same blue note badge a unit tile carries, for the same
                      reason: the floor note ("DRILL HOLES IN FASCIA") is the
                      kind of thing you need to know you have BEFORE opening
                      the floor, and this list was the only screen that hid
                      it. */}
                  {floorNote(floor) && (
                    <span
                      title={floorNote(floor)}
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-500 text-white"
                    >
                      <Icon name="note" size={12} />
                    </span>
                  )}
                </span>
                <span className="ml-3 shrink-0 text-sm text-neutral-500">
                  {total > 0 && done === total ? (
                    <>
                      <Icon name="check" size={16} className="text-emerald-600" /> done
                    </>
                  ) : (
                    `${done}/${total}`
                  )}
                </span>
              </Link>
              <button
                type="button"
                onClick={() => void handleDuplicateFloor(floor.id, floor.label)}
                aria-label={`Duplicate ${floor.label}`}
                title="Duplicate this floor's units and measurements"
                className="flex w-12 items-center justify-center rounded-r-xl border-l border-neutral-200 text-neutral-500 active:bg-neutral-50 dark:border-neutral-800 dark:active:bg-neutral-900"
              >
                <Icon name="copy" />
              </button>
            </div>
          ))}
        </div>

        {adding ? (
          <div className="mt-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Level 5 or Batch 4"
              aria-label="Floor name"
              autoFocus
              className="mb-3 min-h-11 w-full rounded-lg border border-neutral-300 px-3 font-medium dark:border-neutral-700 dark:bg-neutral-900"
            />
            {/* Asked every time, never carried over: the answer decides every
                option below it and every entry screen on the floor. */}
            <FloorKindPicker
              value={newDefaults && floorKind(newDefaults)}
              onPick={(kind) => setNewDefaults(startFloorDefaults(kind, floors.map((r) => r.floor.defaults)))}
            />
            {newDefaults && (
              <div className="mt-4">
                <FloorDefaultsForm value={newDefaults} onChange={setNewDefaults} />
              </div>
            )}
            {(!newLabel.trim() || !newDefaults) && (
              <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-300">
                {newDefaults ? "Name the floor to add it." : newLabel.trim() ? "Pick what's on it." : "Name the floor and pick what's on it."}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={handleAddFloor}
                disabled={!newLabel.trim() || !newDefaults || saving}
                className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Adding…" : "Add floor"}
              </button>
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm dark:bg-neutral-800"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNewDefaults(null);
              setAdding(true);
            }}
            className="mt-3 min-h-11 w-full rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
          >
            + Add floor
          </button>
        )}
      </section>

      {pmShown.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-neutral-500">Open PM deficiencies ({pmOpen.length})</h2>
          <DeficiencyList
            items={pmShown}
            unitNumber={(id) => unitNumbers.get(id) ?? "?"}
            windowLabel={(id) => windowLabels.get(id) ?? "Blind"}
            onResolve={(id) => void handleDeficiency(id, "resolved")}
            onReopen={(id) => void handleDeficiency(id, "open")}
          />
        </section>
      )}

      <FixBatchesCard projectId={projectId} refreshKey={fixesVersion} />
      <DeficiencyReportCard projectId={projectId} projectName={project.name} count={deficiencies.length} />

      {/* Contract, invoices, trips and PM access, folded under one heading.
          A crew member who only measures scrolled past all four to reach
          anything else (2026-10-08, "overwhelming for a new user"); the
          person who runs the money opens it once and this phone keeps it
          open on every job. */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800">
        <button
          type="button"
          onClick={toggleBusiness}
          aria-expanded={businessOpen}
          className="flex min-h-14 w-full items-center justify-between gap-3 px-4 text-left"
        >
          <span>
            <span className="block font-semibold">Business</span>
            <span className="block text-xs text-neutral-500">Contract · invoices · site trips · PM access</span>
          </span>
          <span aria-hidden className={`shrink-0 text-xs text-neutral-400 transition-transform ${businessOpen ? "rotate-180" : ""}`}>
            ▾
          </span>
        </button>
        {businessOpen && (
          <div className="flex flex-col gap-6 border-t border-neutral-200 p-4 dark:border-neutral-800">
            <MoneyCard project={project} onProjectChange={setProject} tripsVersion={tripsVersion} />
            <TripLog projectId={projectId} onChange={() => setTripsVersion((v) => v + 1)} />
            <PmAccessCard projectId={projectId} projectName={project.name} />
          </div>
        )}
      </section>

      {/* Set once per job, read often: one line until it's being changed. */}
      <section>
        {editingTags ? (
          <>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-500">Room tags</h2>
              <button type="button" onClick={() => setEditingTags(false)} className="min-h-11 px-2 text-sm text-blue-600">
                Done
              </button>
            </div>
            <TagChipEditor chips={project.tag_chips} onChange={handleChipsChange} />
          </>
        ) : (
          <button
            type="button"
            onClick={() => setEditingTags(true)}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-neutral-200 px-4 text-left text-sm dark:border-neutral-800"
          >
            <span className="shrink-0 font-semibold text-neutral-500">Room tags</span>
            <span className="min-w-0 flex-1 truncate">{project.tag_chips.join("  ") || "none"}</span>
            <span className="shrink-0 text-blue-600">Edit</span>
          </button>
        )}
      </section>
    </main>
  );
}
