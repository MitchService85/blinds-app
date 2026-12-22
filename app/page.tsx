"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/icon";
import Link from "next/link";
import { isDemoRow, seedDemoIfNeeded } from "@/lib/demo";
import { db, listProjects } from "@/lib/db";
import { useSyncStatus } from "@/lib/sync";
import { countCovers } from "@/lib/covering";
import type { InvoiceRecord, Project } from "@/lib/types";
import { formatCents } from "@/lib/pricing";
import { compareFloorLabels } from "@/lib/floor-copy";
import { JobCard, type FloorProgress, type JobMoney } from "@/components/job-card";
import { ViewportPinned } from "@/components/viewport-layer";
import { WelcomeSheet } from "@/components/welcome-sheet";
import { WELCOME_DISMISSED_KEY } from "@/lib/guide";
import { SyncStatus } from "@/components/sync-status";
import { installOf, isBlocked, unitsWithOutstanding } from "@/components/status";
import { isCrewIssue } from "@/lib/issues";
import { recallScreen, rememberScreen } from "@/lib/screen-cache";
import { useRemoteVersion } from "@/lib/sync-events";
import { readPref, writePref } from "@/lib/local-pref";

interface ProjectRow {
  project: Project;
  floors: FloorProgress[];
  money: JobMoney | null;
  /** Open PM deficiencies on this job. */
  deficiencies: number;
}

/** Cross-job totals for the strip at the top — the recap Mitch asked for
 * before opening any one job. Everything here is derived from rows the
 * dashboard already loads; nothing is stored. */
interface Overview {
  jobs: number;
  blinds: number;
  /** Units not yet installed, excluding N/A and blocked. */
  to_install: number;
  blocked: number;
  outstanding_cents: number;
  drafts: number;
  deficiencies: number;
}

function moneyFor(invoices: InvoiceRecord[]): JobMoney | null {
  if (invoices.length === 0) return null;
  let invoiced = 0;
  let outstanding = 0;
  let drafts = 0;
  for (const inv of invoices) {
    if (inv.status === "draft") drafts++;
    else {
      invoiced += inv.total_cents;
      if (inv.status === "sent") outstanding += inv.total_cents;
    }
  }
  return { invoiced_cents: invoiced, outstanding_cents: outstanding, drafts };
}

/** The home list as last drawn — see lib/screen-cache. */
interface HomeScreen {
  rows: ProjectRow[];
  onlySample: boolean;
}

const EXPANDED_STORAGE_KEY = "measure:dashboard:expanded";

/** Whether the first-run welcome was answered on this phone ("server" pre-hydration). */
const subscribeNever = () => () => {};
const readWelcome = () => readPref(WELCOME_DISMISSED_KEY);

const REMOTE_TABLES_HOME = ["projects", "floors", "units", "windows", "invoices", "deficiencies"] as const;

export default function Home() {
  const { signedIn } = useSyncStatus();
  // What the list showed last time (for this sign-in state), so coming back
  // from a job draws it at once — see lib/screen-cache.
  const screenKey = `home:${signedIn ? "in" : "out"}`;
  const [remembered] = useState(() => recallScreen<HomeScreen>(screenKey));
  const [rows, setRows] = useState<ProjectRow[] | null>(remembered?.rows ?? null);
  // Jobs start collapsed so a dashboard of several fits on one screen; the
  // ones you open stay open, per device, because the job you are working
  // this week is the one you want to land on every morning.
  const [expanded, setExpanded] = useState<Set<string>>(
    // Remembered within the visit so Back draws the list the height it was.
    () => recallScreen<Set<string>>("home:expanded") ?? new Set()
  );
  useEffect(() => {
    rememberScreen("home:expanded", expanded);
  }, [expanded]);
  /**
   * True on a phone holding nothing but the sample job — a new user. Read
   * from the jobs actually on the device, NOT from "signed out": the sign-in
   * state starts false on every launch until the session loads, so keying
   * the welcome on it would flash it at a signed-in crew on startup.
   */
  const [onlySample, setOnlySample] = useState(remembered?.onlySample ?? false);
  const welcomeAnswered = useSyncExternalStore(subscribeNever, readWelcome, () => "server");
  const [welcomeClosed, setWelcomeClosed] = useState(false);
  // Redraw when another phone's work arrives.
  const remote = useRemoteVersion(REMOTE_TABLES_HOME);
  const showWelcome = onlySample && welcomeAnswered === null && !welcomeClosed;

  useEffect(() => {
    const stored = readPref(EXPANDED_STORAGE_KEY);
    if (!stored) return;
    try {
      const ids: unknown = JSON.parse(stored);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (Array.isArray(ids)) setExpanded(new Set(ids.filter((id) => typeof id === "string")));
    } catch {
      // A corrupt entry just means everything starts collapsed.
    }
  }, []);

  function toggleExpanded(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writePref(EXPANDED_STORAGE_KEY, JSON.stringify([...next]));
      return next;
    });
  }

  useEffect(() => {
    let cancelled = false;

    async function load() {
      // The sandbox exists so a signed-out visitor has something to try. It
      // used to be four real client jobs, which meant anyone opening the app
      // saw a customer's measurements.
      await seedDemoIfNeeded();
      // Four bulk reads and in-memory grouping. The obvious per-project /
      // per-floor / per-unit queries are ~100 sequential IndexedDB round
      // trips on today's data and grow with every job — noticeable on a
      // phone, and the dashboard is the screen that opens most.
      const [projects, allFloors, allUnits, allWindows, allInvoices, openDeficiencies] = await Promise.all([
        listProjects(),
        db.floors.filter((f) => !f.deleted).toArray(),
        db.units.filter((u) => !u.deleted).toArray(),
        db.windows.filter((w) => !w.deleted).toArray(),
        db.invoices.filter((i) => !i.deleted).toArray(),
        db.deficiencies.filter((d) => !d.deleted && d.status === "open").toArray(),
      ]);
      const invoicesByProject = new Map<string, InvoiceRecord[]>();
      for (const inv of allInvoices) {
        const list = invoicesByProject.get(inv.project_id) ?? [];
        list.push(inv);
        invoicesByProject.set(inv.project_id, list);
      }

      const floorsByProject = new Map<string, typeof allFloors>();
      for (const f of [...allFloors].sort((a, b) => compareFloorLabels(a.label, b.label))) {
        const list = floorsByProject.get(f.project_id) ?? [];
        list.push(f);
        floorsByProject.set(f.project_id, list);
      }
      const unitsByFloor = new Map<string, typeof allUnits>();
      for (const u of allUnits) {
        const list = unitsByFloor.get(u.floor_id) ?? [];
        list.push(u);
        unitsByFloor.set(u.floor_id, list);
      }
      const outstanding = unitsWithOutstanding(allWindows, openDeficiencies);
      const windowsByUnit = new Map<string, typeof allWindows>();
      for (const w of allWindows) {
        const list = windowsByUnit.get(w.unit_id) ?? [];
        list.push(w);
        windowsByUnit.set(w.unit_id, list);
      }

      // Signed out you get the sandbox and nothing else; signed in you get
      // your company's real jobs and not the sandbox. The server already
      // refuses another tenant's rows — this is the local half, so a shared
      // or borrowed phone cannot show a client's work to whoever picks it up.
      // A job started on this phone while signed out carries no company yet
      // (it is stamped on the first upload after sign-in). It is this phone's
      // own work, not another tenant's, and used to vanish from this list the
      // moment it was created.
      const visible = projects.filter((p) => (signedIn ? !isDemoRow(p) : isDemoRow(p) || !p.company_id));

      const nextRows: ProjectRow[] = visible.map((project) => {
        const floorProgress: FloorProgress[] = (floorsByProject.get(project.id) ?? []).map(
          (floor) => {
            const relevant = (unitsByFloor.get(floor.id) ?? []).filter((u) => u.status !== "na");
            const covers = countCovers(
              relevant.flatMap((u) => windowsByUnit.get(u.id) ?? []),
              floor.defaults
            );
            let installStaged = 0;
            let installDone = 0;
            let installBlocked = 0;
            for (const unit of relevant) {
              if (isBlocked(unit, outstanding.has(unit.id))) installBlocked++;
              else if (installOf(unit) === "staged") installStaged++;
              else if (installOf(unit) === "done") installDone++;
            }
            const hasInstallActivity = installStaged + installDone + installBlocked > 0;
            return {
              id: floor.id,
              label: floor.label,
              done: relevant.filter((u) => u.status === "done").length,
              total: relevant.length,
              blinds: covers.blinds,
              drapes: covers.drapes,
              install: hasInstallActivity
                ? { staged: installStaged, done: installDone, blocked: installBlocked }
                : null,
            };
          }
        );
        return {
          project,
          floors: floorProgress,
          money: moneyFor(invoicesByProject.get(project.id) ?? []),
          // The PM's complaints; the crew's own problems show on the units.
          deficiencies: openDeficiencies.filter((d) => d.project_id === project.id && !isCrewIssue(d)).length,
        };
      });

      if (!cancelled) {
        const sampleOnly = !projects.some((p) => !isDemoRow(p));
        setRows(nextRows);
        setOnlySample(sampleOnly);
        rememberScreen<HomeScreen>(screenKey, { rows: nextRows, onlySample: sampleOnly });
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [signedIn, remote, screenKey]);

  const overview: Overview | null =
    rows && rows.length > 0
      ? rows.reduce<Overview>(
          (acc, row) => {
            acc.jobs += 1;
            for (const f of row.floors) {
              acc.blinds += f.blinds;
              const installed = f.install?.done ?? 0;
              const blocked = f.install?.blocked ?? 0;
              acc.blocked += blocked;
              acc.to_install += Math.max(0, f.total - installed - blocked);
            }
            acc.outstanding_cents += row.money?.outstanding_cents ?? 0;
            acc.drafts += row.money?.drafts ?? 0;
            acc.deficiencies += row.deficiencies;
            return acc;
          },
          { jobs: 0, blinds: 0, to_install: 0, blocked: 0, outstanding_cents: 0, drafts: 0, deficiencies: 0 }
        )
      : null;

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 pb-24">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="text-xl font-semibold">Measure</h1>
        {/* Wraps rather than running off the edge: three chips plus a long
            sync label (e.g. "214 pending") does not fit a 320px phone on one
            line. No-wrap goes on each chip, never on this row's children:
            SyncStatus renders its sign-in sheet as a sibling of its chip, and
            a blanket rule here stopped the sheet's text wrapping — the sheet
            grew past the screen and its button went with it (2026-09-10). */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SyncStatus />
          <Link
            href="/company"
            className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border border-neutral-300 px-3 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
          >
            <Icon name="settings" size={18} />
            Settings
          </Link>
          {/* Labelled, not a bare "?": a new user doesn't know a circle with a
              question mark is where the help lives. */}
          <Link
            href="/help"
            className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border border-neutral-300 px-3 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
          >
            <Icon name="help" size={18} />
            Guide
          </Link>
        </div>
      </header>

      {rows === null && <div className="text-sm text-neutral-500">Loading…</div>}

      {overview && (
        <section
          aria-label="Overview"
          className="grid grid-cols-3 gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
        >
          <Stat label={overview.jobs === 1 ? "job" : "jobs"} value={String(overview.jobs)} />
          <Stat label="blinds" value={overview.blinds.toLocaleString("en-CA")} />
          <Stat label="units to install" value={String(overview.to_install)} />
          <Stat
            label="blocked"
            value={String(overview.blocked)}
            tone={overview.blocked > 0 ? "amber" : undefined}
          />
          {/* Neutral: money owed is not a deficiency or a blocked unit, and
              amber on this screen means one of those (PLAN v2.8 colours). */}
          <Stat label="outstanding" value={formatCents(overview.outstanding_cents)} wide />
          {overview.drafts > 0 && (
            <Stat label={overview.drafts === 1 ? "draft invoice" : "draft invoices"} value={String(overview.drafts)} />
          )}
          {overview.deficiencies > 0 && (
            <Stat
              label={overview.deficiencies === 1 ? "PM deficiency" : "PM deficiencies"}
              value={String(overview.deficiencies)}
              tone="amber"
            />
          )}
        </section>
      )}

      {rows !== null && rows.length === 0 && (
        <div className="rounded-xl border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500 dark:border-neutral-700">
          No jobs yet. Tap + New to start one.
        </div>
      )}

      <div className="flex flex-col gap-3">
        {rows?.map((row) => (
          <JobCard
            key={row.project.id}
            project={row.project}
            floors={row.floors}
            money={row.money}
            deficiencies={row.deficiencies}
            expanded={expanded.has(row.project.id)}
            onToggle={() => toggleExpanded(row.project.id)}
          />
        ))}
      </div>

      {/* Pinned through the viewport layer rather than a bare `fixed`, which
          is what left it hovering over the middle of the job list on an
          iPhone (2026-10-06). components/viewport-layer.tsx explains why,
          and drops it back into the flow if it is mis-anchored anyway. */}
      <ViewportPinned
        pinnedClassName="fixed bottom-5 right-5 z-30"
        flowClassName="mt-auto self-end pt-2"
      >
        <Link
          href="/new"
          className="flex h-14 items-center gap-2 rounded-full bg-blue-600 px-5 text-white shadow-lg active:bg-blue-700"
        >
          <span className="text-xl leading-none">+</span>
          <span className="text-sm font-medium">New</span>
        </Link>
      </ViewportPinned>
      {showWelcome && <WelcomeSheet onClose={() => setWelcomeClosed(true)} />}
    </main>
  );
}

function Stat({
  label,
  value,
  tone,
  wide = false,
}: {
  label: string;
  value: string;
  tone?: "amber";
  wide?: boolean;
}) {
  return (
    <div className={`flex flex-col ${wide ? "col-span-2" : ""}`}>
      <span
        className={`text-lg font-semibold tabular-nums leading-tight ${
          tone === "amber" ? "text-amber-700 dark:text-amber-300" : ""
        }`}
      >
        {value}
      </span>
      <span className="text-[11px] text-neutral-500 dark:text-neutral-400">{label}</span>
    </div>
  );
}
