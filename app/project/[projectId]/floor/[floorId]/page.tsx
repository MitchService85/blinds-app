"use client";

import { sortUnitsForDisplay, suggestUnitNumber } from "@/lib/unit-sort";
import { Icon } from "@/components/icon";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  createUnit,
  deleteFloor,
  deleteUnit,
  getFloor,
  getProject,
  listUnits,
  listWindows,
  updateFloor,
  updateUnit,
} from "@/lib/db";
import { checkFloorTagSpread, checkUnitWindows, type MeasurementWarning } from "@/lib/checks";
import type { Floor, FloorDefaults, InstallStatus, Project, Unit, UnitStatus, WindowRecord } from "@/lib/types";
import { UnitTile } from "@/components/unit-tile";
import { InstallTile } from "@/components/install-tile";
import { InstallActionSheet, type InstallAction } from "@/components/install-action-sheet";
import {
  blockedOf,
  deriveInstallState,
  lockedOf,
  outstandingByUnit,
  type InstallTileState,
} from "@/components/status";
import { FloorDefaultsForm } from "@/components/floor-defaults-form";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";
import { countCovers, coverLabel, floorKind, setFloorKind, windowProduct, type FloorKind } from "@/lib/covering";
import { FloorKindPicker } from "@/components/floor-kind-picker";
import { windowTagLabel } from "@/lib/export/shared";
import { floorSettingParts } from "@/lib/floor-summary";
import { findDuplicateUnitNumbers, mergeUnits } from "@/lib/merge-units";
import { BottomBar } from "@/components/bottom-bar";
import { deficiencySummary } from "@/components/window-issue";
import { deficiencyOpen, inWalkOrder, isCrewIssue } from "@/lib/issues";
import { PmChip } from "@/components/deficiency-list";
import { adoptLegacyIssues, listDeficiencies } from "@/lib/db";
import type { Deficiency } from "@/lib/types";
import { BackButton } from "@/components/back-button";
import { unitRooms } from "@/lib/tags";
import { readPref, writePref } from "@/lib/local-pref";
import { useRemoteVersion } from "@/lib/sync-events";
import { recallScreen, rememberScreen } from "@/lib/screen-cache";

const REMOTE_TABLES_FLOOR = ["projects", "floors", "units", "windows", "deficiencies"] as const;

type FloorMode = "measure" | "install";
const FLOOR_MODE_KEY_PREFIX = "measure:floorMode:";

interface FloorPageData {
  project: Project | null;
  floor: Floor | null;
  units: Unit[];
  windowsByUnit: Map<string, WindowRecord[]>;
}

/** The floor as last drawn — see lib/screen-cache. */
interface FloorScreen extends FloorPageData {
  deficiencies: Deficiency[];
  mode: FloorMode;
}

/** Pure data load (no state writes) shared by the mount effect and the
 * post-mutation refresh handler used by event handlers below. */
async function loadFloorPageData(projectId: string, floorId: string): Promise<FloorPageData> {
  const [p, f] = await Promise.all([getProject(projectId), getFloor(floorId)]);
  if (!f) return { project: p ?? null, floor: null, units: [], windowsByUnit: new Map() };
  const us = sortUnitsForDisplay(await listUnits(floorId));
  const map = new Map<string, WindowRecord[]>();
  await Promise.all(
    us.map(async (u) => {
      map.set(u.id, await listWindows(u.id));
    })
  );
  return { project: p ?? null, floor: f, units: us, windowsByUnit: map };
}

export default function FloorPage() {
  const { projectId, floorId } = useParams<{ projectId: string; floorId: string }>();
  const router = useRouter();

  // What this floor showed last time, so Back draws it at once (and at the
  // same scroll position) instead of "Loading…" — see lib/screen-cache.
  const screenKey = `floor:${floorId}`;
  const [remembered] = useState(() => recallScreen<FloorScreen>(screenKey));
  const [project, setProject] = useState<Project | null>(remembered?.project ?? null);
  const [floor, setFloor] = useState<Floor | null>(remembered?.floor ?? null);
  const [units, setUnits] = useState<Unit[]>(remembered?.units ?? []);
  const [windowsByUnit, setWindowsByUnit] = useState<Map<string, WindowRecord[]>>(
    remembered?.windowsByUnit ?? new Map()
  );
  const [editingDefaults, setEditingDefaults] = useState(false);
  const [addingUnit, setAddingUnit] = useState(false);
  const [newUnitNumber, setNewUnitNumber] = useState("");
  // True until the tech types in the add-unit box. The auto-suggested next
  // number ("431") is accepted by just tapping Add, but the first keystroke
  // REPLACES it — nobody should have to backspace a suggestion away when
  // the building isn't measured in order (field note, 44 Charles batch 4).
  const [unitInputPristine, setUnitInputPristine] = useState(true);
  const [addError, setAddError] = useState<string | null>(null);
  /**
   * The amber "worth a second look" panel. Opened either by marking a unit
   * done or by tapping a tile's ⚠ — the badge used to be the end of the
   * road, a hard-coded `title="Check measurements"` that iOS never shows
   * anywhere ("801 has the warning symbol but no note as to why",
   * 2026-10-06). A flag you cannot read is a flag you cannot act on.
   */
  const [shownWarnings, setShownWarnings] = useState<
    { title: string; items: MeasurementWarning[] } | null
  >(null);
  const warningPanelRef = useRef<HTMLDivElement>(null);
  const [noteUnitId, setNoteUnitId] = useState<string | null>(null);
  const [mode, setMode] = useState<FloorMode>(remembered?.mode ?? "measure");
  const [installSheetUnitId, setInstallSheetUnitId] = useState<string | null>(null);
  const [deficiencies, setDeficiencies] = useState<Deficiency[]>(remembered?.deficiencies ?? []);
  const remote = useRemoteVersion(REMOTE_TABLES_FLOOR);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // A blind flagged the old single-issue way becomes a deficiency first.
      const moved = await adoptLegacyIssues().catch(() => 0);
      const rows = await listDeficiencies(projectId);
      // Moving one clears the window's old fields, so reload the windows too:
      // with the stale copy the tile would count that deficiency twice, once
      // as the old field and once as the new row ("2 to fix" for one).
      const data = moved > 0 ? await loadFloorPageData(projectId, floorId) : null;
      if (cancelled) return;
      setDeficiencies(rows);
      if (data?.floor) setWindowsByUnit(data.windowsByUnit);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, floorId, remote]);

  useEffect(() => {
    const stored = readPref(`${FLOOR_MODE_KEY_PREFIX}${floorId}`);
    // One-time sync from an external store (localStorage) on mount, guarded
    // to client-only so the server-rendered/hydration-time default
    // ("measure") never mismatches — not a props/state mirroring anti-pattern.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored === "measure" || stored === "install") setMode(stored);
  }, [floorId]);

  useEffect(() => {
    if (floor) rememberScreen<FloorScreen>(screenKey, { project, floor, units, windowsByUnit, deficiencies, mode });
  }, [screenKey, project, floor, units, windowsByUnit, deficiencies, mode]);

  function selectMode(next: FloorMode) {
    setMode(next);
    writePref(`${FLOOR_MODE_KEY_PREFIX}${floorId}`, next);
  }

  const warningsByUnit = useMemo(() => {
    const map = new Map<string, MeasurementWarning[]>();
    // The room-tag check needs the whole floor to judge one unit (see
    // checkFloorTagSpread), so it is computed once here and filed under the
    // unit it belongs to, beside that unit's own measurement warnings.
    const perUnit = units.map((u) => ({ unit: u, windows: windowsByUnit.get(u.id) ?? [] }));
    const tagSpread = new Map(
      checkFloorTagSpread(perUnit, floor?.defaults).map((w) => [w.unit_number, w] as const)
    );
    for (const unit of units) {
      const warnings = checkUnitWindows(unit, windowsByUnit.get(unit.id) ?? [], floor?.defaults);
      const spread = tagSpread.get(unit.number);
      if (spread) warnings.push(spread);
      if (warnings.length > 0) map.set(unit.id, warnings);
    }
    return map;
  }, [units, windowsByUnit, floor?.defaults]);

  // Two phones apart can each create the same unit number (the add-unit
  // check only sees its own device); after sync the floor holds duplicate
  // tiles. Surface them with a one-tap loss-free merge instead of letting an
  // export quietly emit both.
  const duplicateNumbers = useMemo(() => findDuplicateUnitNumbers(units), [units]);

  async function handleMergeDuplicates(number: string, ids: string[]) {
    const proceed = window.confirm(
      `Merge the ${ids.length} "${number}" tiles into one unit? Every window and photo from both is kept.`
    );
    if (!proceed) return;
    const [keepId, ...rest] = ids;
    for (const dropId of rest) {
      await mergeUnits(keepId, dropId);
    }
    await refresh();
  }

  // Open deficiencies per unit (crew and PM, on a blind or the whole unit):
  // yellow once installed, and the count the tile shows.
  const outstanding = useMemo(
    () => outstandingByUnit([...windowsByUnit.values()].flat(), deficiencies),
    [windowsByUnit, deficiencies]
  );

  /**
   * The install line, counted the way the tiles are coloured so the numbers
   * add up to the units on the grid. Leads with what is left: an installed
   * unit still holding a deficiency is not done, so it counts as still to do
   * (Mitch, 2026-10-16 — see isBlocked).
   */
  const installSummary = useMemo(() => {
    const counts: Record<InstallTileState, number> = {
      na: 0, locked: 0, blocked: 0, done: 0, staged: 0, not_started: 0,
    };
    for (const u of units) counts[deriveInstallState(u, (outstanding.get(u.id)?.open ?? 0) > 0)]++;
    const total = units.length - counts.na;
    return { counts, total, toDo: total - counts.done };
  }, [units, outstanding]);

  /**
   * Everything still to fix on the floor, in one list below the grid, grouped
   * by unit in grid order: every open deficiency (the crew's and the PM's, on a
   * blind or the whole unit) and every unit put on hold by hand. It replaces
   * three boxes — blocked notes, "Blind issues" and a rose PM list — that said
   * overlapping things in three colours above the grid (v2.8 review). Fixing
   * happens on the unit screen; each row goes straight to its blind there.
   */
  const stillToFix = useMemo(() => {
    type Row = { key: string; unit: Unit; label: string; text: string; pm: string | null; href: string };
    const rows: Row[] = [];
    const base = `/project/${projectId}/floor/${floorId}/unit/`;
    for (const u of units) {
      const ws = new Map((windowsByUnit.get(u.id) ?? []).map((w) => [w.id, w]));
      if (blockedOf(u))
        rows.push({
          key: `hold-${u.id}`, unit: u, label: "On hold",
          text: u.note.trim() || "no reason noted yet", pm: null, href: base + u.id,
        });
      const own = deficiencies.filter((d) => d.unit_id === u.id && deficiencyOpen(d));
      for (const d of inWalkOrder(own, (id) => ws.get(id)?.sort_order)) {
        const w = d.window_id ? ws.get(d.window_id) : undefined;
        rows.push({
          key: d.id, unit: u,
          label: !d.window_id ? "Whole unit" : w ? windowTagLabel(w) : "Removed blind",
          text: deficiencySummary(d),
          pm: isCrewIssue(d) ? null : d.raised_by,
          href: base + u.id + (w ? `#w-${w.id}` : ""),
        });
      }
    }
    return rows;
  }, [units, windowsByUnit, deficiencies, projectId, floorId]);
  // Remembered with the screen: Back from fixing row 8 of 12 used to return
  // to a list folded to five again.
  const [showAllToFix, setShowAllToFixState] = useState(() => recallScreen<boolean>(`${screenKey}:showAll`) ?? false);
  const setShowAllToFix = (update: (v: boolean) => boolean) =>
    setShowAllToFixState((v) => {
      const next = update(v);
      rememberScreen<boolean>(`${screenKey}:showAll`, next);
      return next;
    });
  /** Which unit a window belongs to, for linking a measurement check to its blind. */
  const unitOfWindow = useMemo(() => {
    const m = new Map<string, string>();
    for (const [unitId, ws] of windowsByUnit) for (const w of ws) m.set(w.id, unitId);
    return m;
  }, [windowsByUnit]);

  /** The running count of recuts the factory owes (their error, they pay). */
  const factoryRecuts = useMemo(() => {
    const unitIds = new Set(units.map((u) => u.id));
    return deficiencies.filter(
      (d) => unitIds.has(d.unit_id) && deficiencyOpen(d) && d.recut === true && d.fault === "factory"
    ).length;
  }, [units, deficiencies]);

  async function refresh() {
    const data = await loadFloorPageData(projectId, floorId);
    if (!data.floor) return;
    setProject(data.project);
    setFloor(data.floor);
    setUnits(data.units);
    setWindowsByUnit(data.windowsByUnit);
  }

  useEffect(() => {
    (async () => {
      const data = await loadFloorPageData(projectId, floorId);
      if (!data.floor) return;
      setProject(data.project);
      setFloor(data.floor);
      setUnits(data.units);
      setWindowsByUnit(data.windowsByUnit);
    })();
  }, [projectId, floorId, remote]);

  function nextUnitNumber(): string {
    return suggestUnitNumber(units, floor?.label ?? "", project?.building_type ?? "residential");
  }

  const addUnitPanelRef = useRef<HTMLDivElement | null>(null);

  function openAddUnit() {
    setNewUnitNumber(nextUnitNumber());
    setUnitInputPristine(true);
    setAddError(null);
    setAddedUnit(null);
    setAddingUnit(true);
    // The panel renders below a long grid, behind the sticky Save & exit bar
    // (and the keyboard on iOS) — bring it into view once it exists. The
    // second, delayed pass re-centers after the on-screen keyboard resizes
    // the visual viewport.
    requestAnimationFrame(() => {
      addUnitPanelRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      addUnitPanelRef.current?.querySelector("input")?.focus();
      setTimeout(() => {
        addUnitPanelRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 350);
    });
  }

  // Guards a double-tap on "Add unit": without it both taps pass the
  // duplicate check against the same stale `units` and create two tiles
  // with one number — which then trips the two-phones merge banner.
  const addUnitBusyRef = useRef(false);
  const [addedUnit, setAddedUnit] = useState<string | null>(null);

  async function handleAddUnit() {
    if (addUnitBusyRef.current) return;
    const number = newUnitNumber.trim();
    if (!number) {
      setAddError("Enter a unit number.");
      return;
    }
    if (units.some((u) => u.number === number)) {
      setAddError("That unit number already exists on this floor.");
      return;
    }
    addUnitBusyRef.current = true;
    try {
      const created = await createUnit({ floor_id: floorId, number, status: "active", sort_order: units.length });
      // Stay open with the next number ready: a floor is added in one go, and
      // closing after each unit meant two taps and a keyboard bounce apiece.
      setNewUnitNumber(
        suggestUnitNumber([...units, created], floor?.label ?? "", project?.building_type ?? "residential")
      );
      setUnitInputPristine(true);
      setAddedUnit(number);
      await refresh();
      requestAnimationFrame(() => {
        const input = addUnitPanelRef.current?.querySelector("input");
        input?.focus();
        input?.select();
        addUnitPanelRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    } finally {
      addUnitBusyRef.current = false;
    }
  }

  async function handleSetStatus(unitId: string, status: UnitStatus) {
    await updateUnit(unitId, { status });
    if (status === "done") {
      // Whatever the tile is already flagging, including the room-tag check.
      const warnings = warningsByUnit.get(unitId) ?? [];
      setShownWarnings(
        warnings.length > 0 ? { title: "Marked done — worth a second look", items: warnings } : null
      );
    }
    await refresh();
  }

  /**
   * Rename this floor. Same read-modify-write funnel as the defaults, and the
   * label is the only field a mistyped floor needs — a floor added as "Block
   * B1, Block B2" could not be corrected at all before this (2026-09-15), on
   * any screen, because nothing in the app ever edited a floor's label.
   */
  async function handleRenameFloor() {
    if (!floor) return;
    const next = window.prompt("Floor / batch name", floor.label)?.trim();
    if (!next || next === floor.label) return;
    setFloor({ ...floor, label: next });
    await updateFloor(floor.id, { label: next });
    triggerSyncIfAvailable();
  }

  /**
   * Delete this floor and everything under it. The confirmation names the
   * cost in units and blinds rather than asking "are you sure": an empty
   * floor added by mistake should go without ceremony, but a measured one is
   * a day's work and the prompt should say so.
   */
  async function handleDeleteFloor() {
    if (!floor) return;
    const unitCount = units.filter((u) => !u.deleted).length;
    const covers = countCovers(units.flatMap((u) => windowsByUnit.get(u.id) ?? []), floor.defaults);
    const what =
      unitCount === 0
        ? `Delete "${floor.label}"? It has nothing in it.`
        : `Delete "${floor.label}" and its ${unitCount} unit${unitCount === 1 ? "" : "s"}` +
          `${covers.blinds + covers.drapes > 0 ? ` / ${coverLabel(covers)}` : ""}? The measurements go with it.`;
    if (!window.confirm(what)) return;
    await deleteFloor(floor.id);
    triggerSyncIfAvailable();
    router.push(`/project/${projectId}`);
  }

  async function handleDeleteUnit(unitId: string) {
    const unit = units.find((u) => u.id === unitId);
    const count = windowsByUnit.get(unitId)?.length ?? 0;
    const what =
      count === 0
        ? `Delete unit ${unit?.number ?? ""}?`
        : `Delete unit ${unit?.number ?? ""} and its ${count} window${count === 1 ? "" : "s"}? The measurements go with it.`;
    if (!window.confirm(what)) return;
    await deleteUnit(unitId);
    await refresh();
    triggerSyncIfAvailable();
  }

  /**
   * Progress (Not started / Staged / Installed) and the two overlays
   * (Blocked, Locked out) are separate controls on the sheet, so each write
   * touches only what the crew tapped — except where one fact implies
   * another, noted below. Blocked does not write here: it asks why first
   * (handleSaveBlock), on the floor, instead of sending the crew into the
   * unit screen as it used to (v2.8 review: "I tapped Blocked and lost my
   * place on the floor").
   */
  async function handleInstallAction(unitId: string, action: InstallAction) {
    const unit = units.find((u) => u.id === unitId);
    if (!unit) return;

    if (action === "block") {
      setInstallSheetUnitId(null);
      setBlockReason(unit.note);
      setBlockUnitId(unitId);
      return;
    }

    let patch: {
      install?: InstallStatus;
      install_blocked?: boolean;
      install_hold?: boolean;
      locked?: boolean;
      status?: Unit["status"];
    };
    switch (action) {
      case "not_started":
        // Undoing a tap, mostly. Blocked and Locked out have toggles of their
        // own now, so this leaves them as they are.
        patch = { install: null };
        break;
      case "staged":
        // Blinds dropped in the unit means we got in; a block stays — staged
        // and waiting on the painters is the usual blocked unit.
        patch = { install: "staged", locked: false };
        break;
      case "installed":
        // Up on the wall: whatever blocked it by hand is over. A deficiency
        // still open keeps it yellow regardless (isBlocked), which the toast
        // below says out loud.
        //
        // An installed unit is a measured unit. The measure tick is a
        // separate manual step, and on floors where the crew went straight
        // to installing it never got pressed: Level 3 at Arbour House read
        // "0/30 done" with 27 units hanging (2026-09-10). Marking N/A units
        // is left alone — they were never meant to be measured.
        patch = {
          install: "done",
          install_blocked: false,
          install_hold: false,
          locked: false,
          ...(unit.status === "active" ? { status: "done" as const } : {}),
        };
        break;
      case "unblock":
        // The note stays: it is the unit's note as well as the reason, and
        // "come back after painters" is still worth reading afterwards.
        patch = { install_blocked: false, install_hold: false };
        break;
      case "locked":
        // Toggle: tapping it again on a locked unit means we got in.
        patch = { locked: !lockedOf(unit) };
        break;
    }
    await updateUnit(unitId, patch);

    setInstallSheetUnitId(null);
    await refresh();
    triggerSyncIfAvailable();

    // Installed, yet the tile stays yellow: say why on the spot, or it looks
    // like the tap did not take (v2.8 review, 109).
    const open = outstanding.get(unitId)?.open ?? 0;
    if (action === "installed" && open > 0) {
      showToast(
        `${unit.number} installed — stays blocked: ${open === 1 ? "1 deficiency" : `${open} deficiencies`} still open.`
      );
    }
  }

  // Why a unit is blocked, asked on the floor. In the page flow rather than in
  // the sheet for the same reason as the note panel: a text field inside a
  // fixed overlay makes WebKit scroll the page away on every keystroke
  // (components/keyboard.tsx).
  const [blockUnitId, setBlockUnitId] = useState<string | null>(null);
  const [blockReason, setBlockReason] = useState("");
  const blockPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!blockUnitId) return;
    const el = blockPanelRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.querySelector("input")?.focus();
  }, [blockUnitId]);

  async function handleSaveBlock() {
    if (!blockUnitId) return;
    const id = blockUnitId;
    setBlockUnitId(null);
    // The reason IS the unit note: one place to read it, on the floor, the
    // sheet and the unit screen alike.
    // A hold, not just a block: it was put on by hand, so marking the unit's
    // deficiencies fixed must not quietly lift it (the painters are still in).
    await updateUnit(id, { install_blocked: true, install_hold: true, note: blockReason.trim() });
    await refresh();
    triggerSyncIfAvailable();
  }

  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function showToast(text: string) {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const notePanelRef = useRef<HTMLDivElement | null>(null);

  function openNoteEditor(unitId: string) {
    setNoteUnitId(unitId);
  }

  // Bring the note panel into view once it has rendered, and put the caret in
  // it. An effect rather than a rAF after setState so it cannot run before
  // the panel exists. Same treatment the add-unit panel gets.
  useEffect(() => {
    if (!noteUnitId) return;
    const el = notePanelRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.querySelector("textarea")?.focus();
  }, [noteUnitId]);

  // The panel renders above the unit grid; a ⚠ tapped on the twentieth tile
  // would otherwise open it out of sight and look like nothing happened.
  useEffect(() => {
    if (!shownWarnings) return;
    warningPanelRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [shownWarnings]);

  async function handleNoteChange(unitId: string, note: string) {
    setUnits((us) => us.map((u) => (u.id === unitId ? { ...u, note } : u)));
    await updateUnit(unitId, { note });
  }

  // Done goes home via router.push(), which never prefetches — so fetch the
  // home screen while the floor is open, and the tap is instant (the back
  // arrow gets the same for free from being a <Link>).
  useEffect(() => {
    router.prefetch("/");
  }, [router]);

  async function handleSaveExit() {
    await triggerSyncIfAvailable();
    router.push("/");
  }

  async function handleDefaultsChange(defaults: FloorDefaults) {
    if (!floor) return;
    // Reflect the keystroke synchronously: the form's inputs are controlled
    // off floor.defaults, and setting state only after the Dexie write made
    // every character wait out a round-trip — laggy caret, characters lost
    // when typing fast, and iOS autocorrect losing the word it was fixing.
    // The write result is not read back for the same reason: with a
    // whole-object `defaults` patch, the last keystroke's write wins as-is.
    setFloor({ ...floor, defaults });
    await updateFloor(floor.id, { defaults });
  }

  /** Changing what a floor is retypes windows already measured, so say so first. */
  function handleKindChange(kind: FloorKind) {
    if (!floor) return;
    const next = setFloorKind(floor.defaults, kind);
    const all = units.flatMap((u) => windowsByUnit.get(u.id) ?? []);
    // Added as a blind or a drape on purpose, so the floor can't stop holding it.
    const after = countCovers(all, next);
    const strays = kind === "blinds" ? { ...after, blinds: 0 } : { ...after, drapes: 0 };
    if (kind !== "both" && strays.blinds + strays.drapes > 0) {
      window.alert(`This floor has ${coverLabel(strays)} measured. Keep it on Both, or delete those first.`);
      return;
    }
    const changed = all.filter((w) => windowProduct(w, next) !== windowProduct(w, floor.defaults));
    if (changed.length > 0) {
      const was = coverLabel(countCovers(changed, floor.defaults));
      const now = coverLabel(countCovers(changed, next));
      if (!window.confirm(`${was} already measured here will turn into ${now}. Change it?`)) return;
    }
    void handleDefaultsChange(next);
  }

  async function handleOrderNumberChange(orderNumber: string) {
    if (!floor) return;
    setFloor({ ...floor, order_number: orderNumber });
    // The write result is deliberately not read back: it is stale by the
    // time it resolves, and setting it would revert an input mid-typing
    // (same failure handleDefaultsChange documents).
    await updateFloor(floor.id, { order_number: orderNumber });
  }

  /** What's on the floor (each bay panel is one blind) — invoicing quantity. */
  const covers = useMemo(
    () =>
      countCovers(
        units.filter((u) => u.status !== "na").flatMap((u) => windowsByUnit.get(u.id) ?? []),
        floor?.defaults
      ),
    [units, windowsByUnit, floor?.defaults]
  );

  if (!floor) return <main className="p-4 text-sm text-neutral-500">Loading…</main>;

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 pb-0">
      <header className="flex items-center gap-3">
        <BackButton href={`/project/${projectId}`} label="Back to the job" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{floor.label}</h1>
          {project && <div className="text-sm text-neutral-500">{project.name}</div>}
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
          {(["measure", "install"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => selectMode(m)}
              aria-pressed={mode === m}
              className={`min-h-11 px-3.5 text-sm font-medium capitalize ${
                mode === m
                  ? "bg-blue-600 text-white"
                  : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </header>

      {/* Measuring settings: nothing an installer changes, and on a phone
          they pushed the install grid half a screen down (v2.8 review). */}
      {mode === "measure" && (
        <button
          type="button"
          onClick={() => setEditingDefaults((v) => !v)}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-neutral-200 p-3 text-left text-xs dark:border-neutral-800"
        >
          <DefaultsSummary defaults={floor.defaults} />
          <JobInfoChips orderNumber={floor.order_number ?? ""} count={coverLabel(covers, floorKind(floor.defaults))} />
          <span className="ml-auto shrink-0 text-blue-600">Edit</span>
        </button>
      )}
      {mode === "measure" && editingDefaults && (
        <div className="flex flex-col gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          {/* "D=1/2", "Rev", "Tight" mean nothing to someone new. Explained
              where they are being changed, not on the always-visible row. */}
          <Link href="/help#floor-settings" className="flex items-center gap-1.5 min-h-11 self-start text-sm text-blue-600 dark:text-blue-400">
            <Icon name="help" size={16} /> What do these settings mean?
          </Link>
          {/* Trips used to be counted here per floor; they are logged per
              project now (components/trip-log.tsx), which is what invoicing
              reads. The field stayed on this form for three weeks after it
              stopped meaning anything (2026-09-15 UI check). */}
          <label>
            <span className="mb-1 block text-sm text-neutral-500">Order number</span>
            <input
              value={floor.order_number ?? ""}
              onChange={(e) => handleOrderNumberChange(e.target.value)}
              placeholder="e.g. 48291"
              className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <FloorKindPicker value={floorKind(floor.defaults)} onPick={handleKindChange} />
          <FloorDefaultsForm value={floor.defaults} onChange={handleDefaultsChange} />

          {/* Renaming and deleting a floor live here, with its other
              settings. Neither existed anywhere in the app before, so a floor
              typed wrong was permanent. */}
          <div className="flex gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
            <button
              type="button"
              onClick={() => void handleRenameFloor()}
              className="min-h-11 flex-1 rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
            >
              Rename floor
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteFloor()}
              className="min-h-11 rounded-lg bg-red-50 px-4 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300"
            >
              Delete floor
            </button>
          </div>
          {/* This card pushes the unit grid a screen down; without a way out
              here the only close was to scroll back up to the summary. */}
          <button
            type="button"
            onClick={() => {
              setEditingDefaults(false);
              window.scrollTo({ top: 0 });
            }}
            className="min-h-11 w-full rounded-lg bg-blue-600 text-sm font-semibold text-white"
          >
            Done
          </button>
        </div>
      )}

      {mode === "measure" && shownWarnings && (
        <div
          ref={warningPanelRef}
          // Neutral, not amber: amber means a deficiency or a block now, and a
          // size check is a "have another look", not something wrong (v2.8).
          className="rounded-xl border border-neutral-300 bg-neutral-100 p-3 text-sm text-neutral-800 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-semibold">{shownWarnings.title}</span>
            <button
              type="button"
              onClick={() => setShownWarnings(null)}
              aria-label="Dismiss"
              className="-my-2 -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          <ul className="flex flex-col gap-1">
            {shownWarnings.items.map((w) => {
              const unitId = unitOfWindow.get(w.window_id);
              const body = (
                <>
                  <Icon name="help" size={14} className="mt-0.5 shrink-0 text-neutral-500" />
                  <span className="flex-1">
                    <b>Check:</b> {w.unit_number}-{w.tag} {w.message}
                  </span>
                </>
              );
              return (
                <li key={`${w.window_id}-${w.message}`}>
                  {unitId ? (
                    <Link
                      href={`/project/${projectId}/floor/${floorId}/unit/${unitId}#w-${w.window_id}`}
                      className="-mx-1 flex min-h-11 items-start gap-1.5 rounded-lg px-1 py-1.5 active:bg-neutral-200 dark:active:bg-neutral-700"
                    >
                      {body}
                      <span aria-hidden className="shrink-0 text-neutral-500">›</span>
                    </Link>
                  ) : (
                    <div className="flex items-start gap-1.5 py-1.5">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-2 text-xs text-neutral-600 dark:text-neutral-400">
            Tap one to open that blind, then Edit it or tap “Looks right”.
          </div>
        </div>
      )}

      {mode === "install" && installSummary.total > 0 && (
        <div>
          <div className="text-base font-semibold">
            {installSummary.toDo === 0
              ? `All ${installSummary.total} installed`
              : `${installSummary.toDo} of ${installSummary.total} still to do`}
          </div>
          {/* Same buckets as the tile colours, so they add up to the grid. */}
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            {(
              [
                [installSummary.counts.done, "installed"],
                [installSummary.counts.staged, "staged"],
                [installSummary.counts.not_started, "not started"],
                [installSummary.counts.blocked, "blocked"],
                [installSummary.counts.locked, "locked out"],
              ] as const
            )
              .filter(([n]) => n > 0)
              .map(([n, what]) => `${n} ${what}`)
              .join(" · ")}
          </div>
        </div>
      )}

      {duplicateNumbers.size > 0 && mode === "measure" && (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          {[...duplicateNumbers].map(([number, ids]) => (
            <div key={number} className="flex items-center gap-2">
              <span className="flex-1">
                <Icon name="alert" size={14} /> Unit <b>{number}</b> exists {ids.length} times — probably measured on two
                phones at once.
              </span>
              <button
                type="button"
                onClick={() => void handleMergeDuplicates(number, ids)}
                className="min-h-11 shrink-0 rounded-lg bg-amber-700 px-3 text-sm font-semibold text-white active:bg-amber-800"
              >
                Merge
              </button>
            </div>
          ))}
        </div>
      )}

      {units.length === 0 && mode === "measure" && (
        <div className="text-sm text-neutral-500">
          No units yet. Tap <b>+</b> to add the first one — the next number is suggested for you.
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {mode === "measure"
          ? units.map((unit) => (
              <UnitTile
                key={unit.id}
                unit={unit}
                windowCount={windowsByUnit.get(unit.id)?.length ?? 0}
                covers={countCovers(windowsByUnit.get(unit.id) ?? [], floor.defaults)}
                href={`/project/${projectId}/floor/${floorId}/unit/${unit.id}`}
                hasWarning={warningsByUnit.has(unit.id)}
                onShowWarnings={() =>
                  setShownWarnings({
                    title: `Unit ${unit.number} — worth a second look`,
                    items: warningsByUnit.get(unit.id) ?? [],
                  })
                }
                rooms={unitRooms(windowsByUnit.get(unit.id) ?? [])}
                onSetStatus={(status) => handleSetStatus(unit.id, status)}
                onDelete={() => handleDeleteUnit(unit.id)}
                onOpenNote={() => openNoteEditor(unit.id)}
              />
            ))
          : units.map((unit) => (
              <InstallTile
                key={unit.id}
                unit={unit}
                covers={countCovers(windowsByUnit.get(unit.id) ?? [], floor.defaults)}
                openCount={outstanding.get(unit.id)?.open ?? 0}
                pmCount={outstanding.get(unit.id)?.pm ?? 0}
                onTap={() => setInstallSheetUnitId(unit.id)}
              />
            ))}
        {mode === "measure" && (
          <button
            type="button"
            onClick={openAddUnit}
            className="flex min-h-16 items-center justify-center rounded-lg border border-dashed border-neutral-300 text-2xl text-neutral-500 active:bg-neutral-50 dark:border-neutral-700 dark:active:bg-neutral-900"
            aria-label="Add unit"
          >
            +
          </button>
        )}
      </div>

      {mode === "measure" && addingUnit && (
        <div ref={addUnitPanelRef} className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <label className="mb-1 block text-sm text-neutral-500">Unit number or zone label</label>
          <input
            value={newUnitNumber}
            onChange={(e) => {
              const typed = e.target.value;
              if (unitInputPristine && newUnitNumber && typed.startsWith(newUnitNumber)) {
                // First keystroke lands after the suggestion — keep only
                // what was typed, dropping the suggestion.
                setNewUnitNumber(typed.slice(newUnitNumber.length));
              } else {
                setNewUnitNumber(typed);
              }
              setUnitInputPristine(false);
              setAddError(null);
            }}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleAddUnit();
              }
            }}
            enterKeyHint="done"
            placeholder={`e.g. "431" or "Level 1 - FE"`}
            type="text"
            autoFocus
            className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 text-lg dark:border-neutral-700 dark:bg-neutral-900"
          />
          {addError && <div role="alert" className="mt-1 text-sm text-red-700 dark:text-red-400">{addError}</div>}
          {!addError && addedUnit && (
            <div role="status" className="mt-1 text-sm text-emerald-700 dark:text-emerald-400">
              ✓ Added {addedUnit}. Add the next, or Done.
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={handleAddUnit}
              className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-semibold text-white"
            >
              Add unit
            </button>
            <button
              type="button"
              onClick={() => setAddingUnit(false)}
              className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm dark:bg-neutral-800"
            >
              {addedUnit ? "Done" : "Cancel"}
            </button>
          </div>
        </div>
      )}

      {/* In the page, not in a fixed overlay. A textarea inside a fixed sheet
          made WebKit scroll the document underneath to the very bottom on
          every keystroke (see components/keyboard.tsx) — the "screen jumps
          to the bottom when I type a note" report. In flow it scrolls like
          any other field and the add-unit panel's reveal handles the rest. */}
      {noteUnitId && (
        <UnitNotePanel
          ref={notePanelRef}
          unit={units.find((u) => u.id === noteUnitId) ?? null}
          onChange={(note) => handleNoteChange(noteUnitId, note)}
          onClose={() => setNoteUnitId(null)}
        />
      )}

      {mode === "install" && blockUnitId && (
        <div
          ref={blockPanelRef}
          className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 dark:border-amber-600 dark:bg-amber-950/40"
        >
          <label className="mb-2 block text-sm font-semibold" htmlFor="block-reason">
            Unit {units.find((u) => u.id === blockUnitId)?.number} — why can&apos;t it be done?
          </label>
          <input
            id="block-reason"
            value={blockReason}
            onChange={(e) => setBlockReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSaveBlock();
              }
            }}
            enterKeyHint="done"
            placeholder="e.g. painters still in BR"
            className="min-h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-base dark:border-neutral-700 dark:bg-neutral-900"
          />
          <div className="mt-1.5 text-xs text-amber-900/80 dark:text-amber-200/80">
            Stays blocked until you tap Unblock or mark it Installed — fixing a deficiency won&apos;t lift it.
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void handleSaveBlock()}
              className="min-h-11 flex-1 rounded-lg bg-amber-500 text-sm font-semibold text-amber-950 active:bg-amber-600"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setBlockUnitId(null)}
              className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm dark:bg-neutral-800"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === "install" && stillToFix.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
          <h2 className="px-3 pt-3 pb-1 text-sm font-semibold">
            Still to fix on this floor ({stillToFix.length})
            {factoryRecuts > 0 && ` — ${factoryRecuts} recut${factoryRecuts === 1 ? "" : "s"} on the factory`}
          </h2>
          <ul className="flex flex-col">
            {(showAllToFix ? stillToFix : stillToFix.slice(0, 5)).map((row, i, shown) => (
              <li
                key={row.key}
                // A heavier rule where the unit changes: the rows are grouped
                // by unit, and the number repeats on each so a row never
                // needs its neighbour to make sense.
                className={
                  i === 0 ? "" : shown[i - 1].unit.id === row.unit.id
                    ? "border-t border-amber-200/70 dark:border-amber-800/60"
                    : "border-t-2 border-amber-300 dark:border-amber-700"
                }
              >
                <Link
                  href={row.href}
                  className="flex min-h-11 items-center gap-2 px-3 py-2 text-sm active:bg-amber-100 dark:active:bg-amber-900/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">
                      {row.unit.number} · {row.label}
                    </span>{" "}
                    — {row.text}
                    {row.pm !== null && (
                      <>
                        {" "}
                        <PmChip name={row.pm} />
                      </>
                    )}
                  </span>
                  <span aria-hidden className="shrink-0 text-amber-600">›</span>
                </Link>
              </li>
            ))}
          </ul>
          {stillToFix.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllToFix((v) => !v)}
              className="min-h-11 w-full border-t border-amber-300 text-sm font-semibold text-amber-900 dark:border-amber-700 dark:text-amber-200"
            >
              {showAllToFix ? "Show fewer" : `Show all ${stillToFix.length}`}
            </button>
          )}
        </section>
      )}

      {toast && (
        <div
          role="status"
          className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-40 mx-auto max-w-sm rounded-xl border-2 border-amber-500 bg-amber-100 px-4 py-3 text-sm font-semibold text-amber-950 shadow-lg dark:bg-amber-900 dark:text-amber-50"
          onClick={() => setToast(null)}
        >
          <Icon name="alert" size={16} /> {toast}
        </div>
      )}

      <BottomBar>
        <button
          type="button"
          onClick={handleSaveExit}
          className="min-h-14 flex-1 rounded-xl bg-neutral-800 text-base font-semibold text-white transition-transform duration-100 active:scale-[0.98] active:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:active:bg-neutral-300"
        >
          Done
        </button>
        <Link
          href={`/project/${projectId}/floor/${floorId}/export`}
          className="flex min-h-14 items-center rounded-xl bg-neutral-800 px-5 text-base font-semibold text-white active:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Export
        </Link>
      </BottomBar>

      {installSheetUnitId && (
        <InstallActionSheet
          unit={units.find((u) => u.id === installSheetUnitId) ?? null}
          windows={windowsByUnit.get(installSheetUnitId) ?? []}
          defaults={floor.defaults}
          issues={deficiencies.filter((d) => d.unit_id === installSheetUnitId)}
          unitHref={`/project/${projectId}/floor/${floorId}/unit/${installSheetUnitId}`}
          onAction={(action) => handleInstallAction(installSheetUnitId, action)}
          onOpenUnit={() => router.push(`/project/${projectId}/floor/${floorId}/unit/${installSheetUnitId}`)}
          onEditNote={() => {
            const id = installSheetUnitId;
            setInstallSheetUnitId(null);
            openNoteEditor(id);
          }}
          onClose={() => setInstallSheetUnitId(null)}
        />
      )}
    </main>
  );
}

function UnitNotePanel({
  ref,
  unit,
  onChange,
  onClose,
}: {
  ref: React.Ref<HTMLDivElement>;
  unit: Unit | null;
  onChange: (note: string) => void;
  onClose: () => void;
}) {
  if (!unit) return null;
  return (
    <div
      ref={ref}
      className="rounded-xl border border-blue-300 bg-blue-50/40 p-4 dark:border-blue-800 dark:bg-blue-950/20"
    >
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-sm font-semibold">Unit {unit.number} note</span>
        <span className="text-xs text-neutral-500">saves as you type</span>
      </div>
      <textarea
        value={unit.note}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. shim, needs fascia, PRIORITY"
        rows={3}
        className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      />
      <button
        type="button"
        onClick={onClose}
        className="mt-3 min-h-11 w-full rounded-lg bg-neutral-800 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900"
      >
        Done
      </button>
    </div>
  );
}

function JobInfoChips({ orderNumber, count }: { orderNumber: string; count: string }) {
  const chips = [
    orderNumber ? `Order #${orderNumber}` : null,
    count,
  ].filter(Boolean) as string[];
  return (
    <>
      {chips.map((c) => (
        <span
          key={c}
          className="rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300"
        >
          {c}
        </span>
      ))}
    </>
  );
}

function DefaultsSummary({ defaults }: { defaults: FloorDefaults }) {
  // Shared with the New job form's folded settings line (lib/floor-summary.ts).
  // Measure and mount are separate chips: they answer different questions
  // (how it was measured vs where it sits) and a floor can be both.
  const parts = floorSettingParts(defaults);

  return (
    <>
      {parts.map((p) => (
        <span key={p} className="rounded-full bg-neutral-100 px-2 py-1 dark:bg-neutral-800">
          {p}
        </span>
      ))}
    </>
  );
}
