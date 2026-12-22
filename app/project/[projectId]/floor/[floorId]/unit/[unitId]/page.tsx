"use client";

import Link from "next/link";
import { checkFloorTagSpread, checkUnitWindows, type MeasurementWarning } from "@/lib/checks";
import { Icon } from "@/components/icon";
import { compressImage } from "@/lib/photos";
import { useCallback, useEffect, useRef, useState } from "react";
import { BottomBar } from "@/components/bottom-bar";
import {
  adoptLegacyIssues,
  createIssue,
  listDeficiencies,
  removeIssue,
  resolveIssue,
  saveIssue,
} from "@/lib/db";
import type { Deficiency } from "@/lib/types";
import { useParams, useRouter } from "next/navigation";
import {
  createWindow,
  deleteWindow,
  getFloor,
  getProject,
  getUnit,
  getWindow,
  listUnits,
  listWindows,
  updateUnit,
  upsertWindow,
  reopenIssue,
  setIssueFixNote,
  createPhoto,
  deletePhoto,
  listPhotos,
} from "@/lib/db";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";
import { WindowBadges } from "@/components/window-badges";
import { computeTagLabels } from "@/lib/tags";
import { findWallRuns, type WallRun } from "@/lib/wall-runs";
import { deficiencyOpen, hasLegacyIssue, legacyIssueOpen } from "@/lib/issues";
import { floorToEighth, formatFraction, totalWidth } from "@/lib/fractions";
import type { ControlOverride, Deduct, Floor, MeasureOverride, MountType, PortalOverride, Project, Unit, WindowRecord, UnitPhoto } from "@/lib/types";
import { floorKind, isDrape } from "@/lib/covering";
import { DrapeForm, stackLabel } from "@/components/drape-form";
import { Keypad, usePrecision } from "@/components/keypad";
import {
  measureOverrideOf as sharedMeasureOverrideOf,
  normalizeMount,
  panelControl,
} from "@/lib/export/shared";
import { syncUnitTagIndices } from "@/components/window-tags";
import { blockedOf, installOf, isBlocked } from "@/components/status";
import { BlindIssues, type IssuePanel } from "@/components/window-issue";
import { BackButton } from "@/components/back-button";
import { Sheet } from "@/components/sheet";
import { useRemoteVersion } from "@/lib/sync-events";

interface DraftWindow {
  id: string | null;
  /**
   * null = no tag chosen yet (nothing tappable has happened for this draft).
   * "" = explicitly "No tag" — valid for office/zone-run entry (see spec:
   * Alcon 2665 Meadowpine), never routed through computeTagLabels/numbered.
   * Anything else = a real room tag.
   */
  tag_base: string | null;
  widths: number[];
  height: number;
  /** Right-side height when the drop is measured at both ends; null = one height. */
  height_right: number | null;
  /** Identical-blind multiplier (Cleveland Clinic Q column). */
  quantity: number;
  control_override: ControlOverride;
  /** null = inherit the floor's mount. */
  mount_override: MountType;
  /** Per-panel control side, parallel to widths. Residential bays only. */
  panel_controls: ControlOverride[];
  /** "I checked this one, it's fine" — silences this window's warnings. */
  checks_ack: boolean;
  /** null = inherit the floor's measure; "none" = explicitly not noted. */
  measure_override: MeasureOverride;
  /** Chain length in whole inches; null = unspecified. */
  chain_length: number | null;
  /** null = inherit the floor's motorized setting. */
  motorized_override: boolean | null;
  deduct: Deduct;
  longer_chain: boolean;
  note: string;
  /** Whether this is a blind or a drape (floors with both), and a drape's stack. */
  portal_override: PortalOverride | null;
}

function blankDraft(product?: PortalOverride["product"]): DraftWindow {
  return {
    id: null,
    tag_base: null,
    widths: [0],
    height: 0,
    height_right: null,
    quantity: 1,
    control_override: null,
    mount_override: null,
    panel_controls: [],
    checks_ack: false,
    measure_override: null,
    chain_length: null,
    motorized_override: null,
    deduct: null,
    longer_chain: false,
    note: "",
    portal_override: product ? { product } : null,
  };
}

/**
 * A row holding nothing but a tag. Every field a tech can set must appear
 * here: anything missing makes a row holding only that field read as "empty"
 * and get deleted on back-out — permanent data loss, and the tombstone syncs
 * to the other phone. (chain/motorized/tight/panel controls were missed when
 * added.)
 */
function isEmptyDraft(d: DraftWindow): boolean {
  return (
    d.widths.every((w) => w === 0) &&
    d.height === 0 &&
    d.height_right === null &&
    !d.portal_override?.stacking &&
    d.quantity === 1 &&
    !d.note &&
    !d.deduct &&
    !d.longer_chain &&
    !d.control_override &&
    !d.mount_override &&
    d.measure_override === null &&
    d.chain_length === null &&
    d.motorized_override === null &&
    d.panel_controls.every((c) => c == null) &&
    !d.checks_ack
  );
}

/** Delete a tag-only row. Problems are set from the list, not the draft, so
 * the stored row is checked first or a problem on it would be lost silently. */
async function dropIfEmpty(d: DraftWindow) {
  if (!d.id || !isEmptyDraft(d)) return;
  const row = await getWindow(d.id);
  if (row && !hasLegacyIssue(row)) await deleteWindow(d.id);
}

/**
 * A stored window's measure override, reading the new column first and
 * falling back to the encodings that preceded it: the tight_override boolean,
 * and older still, "inside_tight" sitting in the mount column.
 */
function measureOverrideOf(
  w: Pick<WindowRecord, "measure_override" | "tight_override" | "mount_override">
): MeasureOverride {
  // Same ladder the exporter and the badge walk — this one only re-spells the
  // answer in the 4-state shape the control uses (null = inherit the floor,
  // "none" = explicitly not noted). It used to walk its own copy in a
  // different order, so a row carrying both a legacy "inside_tight" mount and
  // tight_override: false read as tight here and as not-noted on the sheet.
  const own = sharedMeasureOverrideOf(w);
  if (own === undefined) return null;
  return own ?? "none";
}

const DEDUCT_OPTIONS: Array<[Exclude<Deduct, null>, string]> = [
  ["Dl", "Left"],
  ["Dr", "Right"],
  ["D", "Both"],
];

const REMOTE_TABLES_UNIT = ["units", "windows", "deficiencies", "photos"] as const;

/**
 * A ruler, for the "Check:" measurement warnings. Drawn in the stroke of
 * components/icon.tsx, whose set has no ruler; those warnings used to wear
 * the same amber ⚠ as a deficiency, so a size worth a second look read like
 * a blind that was wrong.
 */
function RulerIcon({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`inline-block shrink-0 align-[-0.2em] ${className}`}
      aria-hidden
    >
      <rect x="2.5" y="8" width="19" height="8" rx="1.5" />
      <path d="M6.5 8v3M10 8v2M13.5 8v3M17 8v2" />
    </svg>
  );
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export default function WindowEntryPage() {
  const { projectId, floorId, unitId } = useParams<{
    projectId: string;
    floorId: string;
    unitId: string;
  }>();

  const [unit, setUnit] = useState<Unit | null>(null);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [windows, setWindows] = useState<WindowRecord[]>([]);
  const [floorWindows, setFloorWindows] = useState<WindowRecord[]>([]);
  /**
   * The OTHER units on this floor, with their windows — only so the
   * room-tag check can run here. It is a floor-level rule (it needs to know
   * whether single-tag units are the exception or the format), and this
   * screen used to compute warnings from checkUnitWindows alone. So the
   * floor grid put an amber ⚠ on unit 801, and opening 801 showed nothing
   * at all: no warning, no "Looks right", nothing to clear. The flag could
   * be seen and never answered (reported 2026-10-07 with a screenshot of
   * exactly that screen).
   */
  const [siblingGroups, setSiblingGroups] = useState<
    { unit: Unit; windows: WindowRecord[] }[]
  >([]);
  const [draft, setDraft] = useState<DraftWindow>(blankDraft());
  /**
   * Whether the entry form is showing. Opening a unit that already has
   * windows starts on the list (Mitch: "show the existing windows, then an
   * Add window button — so you don't scroll to the bottom to see what
   * exists"); an empty unit goes straight to entry. null until the first
   * window load decides. Save · next never leaves entry mode, so rapid-fire
   * zone runs stay tap-free.
   */
  const [entryOpen, setEntryOpen] = useState<boolean | null>(null);
  const [activeField, setActiveField] = useState<number | "height" | "height_right" | "stack">(0);
  const [precision, setPrecision] = usePrecision();
  const [error, setError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  /** What Save just stored ("LR2 · 48 3/8 × 84"), shown on the button: the
   * saved row itself is in the list below the fold. */
  const [lastSaved, setLastSaved] = useState("");
  /** The height came from the last blind ("last") or the same room in another
   * unit ("unit") and has not been looked at. The carried room gets an amber
   * banner; a carried height used to get nothing, and a window a foot shorter
   * went in at the old height. */
  const [heightCarried, setHeightCarried] = useState<false | "last" | "unit">(false);
  /** A drape's right-hand drop, carried the same way but looked at on its own. */
  const [rightCarried, setRightCarried] = useState(false);
  /** A saved row is loaded in the form, whichever way it was opened. */
  const [editing, setEditing] = useState(false);
  /** Editing a blind opened from the list: Save goes back to the list
   * instead of starting a new blank window that a stray digit would create. */
  const [editFromList, setEditFromList] = useState(false);
  /** A measurement check on the blind just saved, while the tape is still on it. */
  const [savedCheck, setSavedCheck] = useState<{ id: string; label: string; message: string } | null>(null);
  const router = useRouter();
  // Bumped only when a genuinely different window becomes the draft (loaded
  // for edit, or cleared after Save · next). Used for the Keypad's remount
  // key — draft.id is NOT usable there: it flips null -> uuid when the row is
  // lazily created on the first digit tap, which would remount the keypad
  // mid-entry and swallow that digit.
  const [draftSeq, setDraftSeq] = useState(0);
  /**
   * Whether the current draft's room tag was chosen for THIS blind, or
   * carried over from the last one by handleSaveNext. Carrying it is what
   * makes a run of windows in one room fast; not being able to see that it
   * was carried is what put a bedroom on the factory sheet as "LR" twice
   * (field note, 2026-09-18). Carried tags render amber until any chip is
   * tapped — including the same one, which is the confirmation.
   */
  const [tagChosen, setTagChosen] = useState(true);
  const [unitNoteOpen, setUnitNoteOpen] = useState(false);
  /**
   * The rarely-used per-window options (quantity, chain, motorized, measure
   * and mount overrides, note) fold away by default: on a 375x812 phone the
   * fully expanded form pushed the fraction keys under the Save bar, and a
   * typical window touches none of them. Opens itself when a window that
   * uses any of them is loaded for edit, so nothing set is ever hidden.
   */
  const [moreOpen, setMoreOpen] = useState(false);
  /**
   * The one deficiency panel open on this screen — an add form on a blind,
   * or one deficiency's fix — or null. Held here rather than per blind so
   * opening one closes any other: two open forms on a long unit was how a
   * fix note ended up typed into the wrong blind.
   */
  const [issuePanel, setIssuePanel] = useState<IssuePanel>(null);
  const [photos, setPhotos] = useState<UnitPhoto[]>([]);
  const [photoView, setPhotoView] = useState<UnitPhoto | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [deficiencies, setDeficiencies] = useState<Deficiency[]>([]);
  // Another phone's edits to this unit redraw it (held while typing).
  const remote = useRemoteVersion(REMOTE_TABLES_UNIT);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // A blind flagged the old single-issue way becomes a problem entry first.
      await adoptLegacyIssues().catch(() => 0);
      const rows = await listDeficiencies(projectId);
      if (!cancelled) setDeficiencies(rows.filter((d) => d.unit_id === unitId));
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, unitId, remote]);

  async function reloadDeficiencies() {
    const rows = await listDeficiencies(projectId);
    setDeficiencies(rows.filter((d) => d.unit_id === unitId));
  }

  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const windowsRef = useRef(windows);
  useEffect(() => {
    windowsRef.current = windows;
  }, [windows]);

  // Serializes the "no row yet, create it on first real edit" path in
  // patchDraft below so a fast burst of digit taps (rapid-fire zone-run
  // entry) can't race and create duplicate window rows.
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  const refreshWindows = useCallback(async () => {
    const ws = await listWindows(unitId);
    ws.sort((a, b) => a.sort_order - b.sort_order);
    setWindows(ws);
    setFloorWindows((prev) => [...prev.filter((w) => w.unit_id !== unitId), ...ws]);
    return ws;
  }, [unitId]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const [u, f] = await Promise.all([getUnit(unitId), getFloor(floorId)]);
      if (!u || !f || cancelled) return;
      const p = await getProject(f.project_id);
      if (cancelled) return;
      setUnit(u);
      setFloor(f);
      setProject(p ?? null);
      if (p?.building_type === "commercial") {
        // Office/zone-run jobs are almost always untagged windows — default
        // the "No tag" chip so rapid-fire entry never needs an extra tap.
        setDraft((d) => (d.tag_base === null && d.id === null ? { ...d, tag_base: "" } : d));
      }

      // This unit's own windows decide the list/entry mode and are what the
      // tech is waiting to see — paint them first. The floor-wide sweep
      // (height prefill only) and the photos (150-250KB data URLs each) load
      // after, off the critical path; on a 183-window commercial floor the
      // sweep alone was 300-600ms of blank screen on an older phone.
      const own = await listWindows(unitId);
      if (cancelled) return;
      own.sort((a, b) => a.sort_order - b.sort_order);
      setWindows(own);
      // With both on the floor there is no form to open until "+ Blind" or
      // "+ Drape" is tapped.
      setEntryOpen((prev) => (prev === null ? own.length === 0 && !f.defaults.mixed : prev));

      void listPhotos(u.id).then((ph) => {
        if (!cancelled) setPhotos(ph);
      });
      void (async () => {
        const allUnits = await listUnits(floorId);
        const all: WindowRecord[] = [];
        const groups: { unit: Unit; windows: WindowRecord[] }[] = [];
        await Promise.all(
          allUnits.map(async (unitRow) => {
            const ws = await listWindows(unitRow.id);
            all.push(...ws);
            // This unit's own row is left out and spliced back in from live
            // state below, so acknowledging a warning clears it immediately
            // instead of waiting for the next sweep.
            if (unitRow.id !== unitId) groups.push({ unit: unitRow, windows: ws });
          })
        );
        if (!cancelled) {
          setFloorWindows(all);
          setSiblingGroups(groups);
        }
      })();
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [unitId, floorId, remote]);

  // Arriving from a floor or sheet row that names one blind
  // (.../unit/<id>#w-<window id>): bring it into view and ring it for a
  // moment, so the eye lands on the one row of a dozen the link was about.
  // Once per visit — a sync redraw must not yank the screen back to it.
  const hashDoneRef = useRef(false);
  useEffect(() => {
    if (hashDoneRef.current || windows.length === 0) return;
    hashDoneRef.current = true;
    const hash = window.location.hash.slice(1);
    if (!hash.startsWith("w-")) return;
    // After the photos have landed above the list, or the row is scrolled
    // to and then pushed back down past the fold.
    window.setTimeout(() => {
      const el = document.getElementById(hash);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      const ring = ["ring-4", "ring-blue-500", "ring-offset-2", "dark:ring-offset-neutral-950"];
      el.classList.add(...ring);
      window.setTimeout(() => el.classList.remove(...ring), 2000);
    }, 300);
  }, [windows]);

  // Best-effort cleanup: drop a truly-empty draft row (tag picked, nothing
  // else ever entered) if the user navigates away mid-edit.
  useEffect(() => {
    return () => {
      void dropIfEmpty(draftRef.current);
    };
  }, []);

  /** Short chips for the collapsed "More options" row, e.g. "×3 · 48" chain". */
  function advancedSummary(d: DraftWindow): string[] {
    const out: string[] = [];
    if (d.quantity > 1) out.push(`×${d.quantity}`);
    if (d.chain_length !== null) out.push(`${d.chain_length}" chain`);
    else if (d.longer_chain) out.push("Longer chain");
    if (d.motorized_override === true) out.push("Motorized");
    if (d.motorized_override === false) out.push("Not motorized");
    if (d.measure_override === "tight") out.push("Tight");
    if (d.measure_override === "finished") out.push("Finished");
    if (d.measure_override === "none") out.push("Not noted");
    if (d.mount_override) out.push(d.mount_override === "inside" ? "Inside" : "Outside");
    if (d.note) out.push("Note");
    return out;
  }

  function findPrefillHeight(tag: string): number {
    const matches = floorWindows.filter(
      (w) => w.tag_base === tag && w.height > 0 && !isDrape(w, floor?.defaults)
    );
    if (matches.length === 0) return 0;
    matches.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return matches[0].height;
  }

  function patchDraft(change: Partial<Omit<DraftWindow, "id" | "tag_base">>) {
    // "Looks right" was said about the old numbers, not these.
    const resized = "widths" in change || "height" in change || "height_right" in change;
    const patch = resized ? { ...change, checks_ack: false } : change;
    setDraft((d) => ({ ...d, ...patch }));
    // Keep the ref in lockstep synchronously — the queued lazy-create below
    // reads draftRef.current, and the effect that syncs it has not run yet,
    // so without this the created row persists the pre-tap values.
    draftRef.current = { ...draftRef.current, ...patch };

    if (draft.id) {
      const id = draft.id;
      const current = windows.find((w) => w.id === id);
      if (current) {
        // Optimistic list update from render state; the durable write merges
        // the patch onto a freshly-read row (serialized on the queue) so it
        // can't write back a tag_index that syncUnitTagIndices rewrote in
        // the DB after this component last refreshed.
        setWindows((ws) => ws.map((w) => (w.id === id ? { ...current, ...patch } : w)));
        writeQueueRef.current = writeQueueRef.current.then(async () => {
          const row = await getWindow(id);
          if (row) await upsertWindow({ ...row, ...patch });
        });
      }
      return;
    }

    if (draft.tag_base === null) return; // nothing chosen yet — nothing to persist

    // A tag is already set (commercial "No tag" auto-default, or carried
    // over from Save · next) but no row exists yet. Create it now, on the
    // first real edit, so rapid-fire zone-run entry is just width-tap-save —
    // queued so a fast burst of taps can't race and create duplicate rows.
    writeQueueRef.current = writeQueueRef.current.then(persistDraft);
  }

  /** Write the draft: onto its row, or as a new one. Only ever run on the queue. */
  async function persistDraft() {
    const latest = draftRef.current;

    // An earlier queued turn already created the row. We cannot just bail:
    // this patch landed while `draft.id` was still stale in the closure
    // above, so it never took the update branch, and dropping it here would
    // silently lose the field — it shows in the UI (draftRef has it) but
    // never reaches the database. Persist the current draft onto the row
    // instead. Idempotent, and it captures every field at once.
    if (latest.id !== null) {
      const existing = await getWindow(latest.id);
      if (existing) {
        await upsertWindow({
          ...existing,
          tag_base: latest.tag_base ?? existing.tag_base,
          widths: latest.widths,
          height: latest.height,
          height_right: latest.height_right,
          quantity: latest.quantity,
          control_override: latest.control_override,
          mount_override: latest.mount_override,
          panel_controls: latest.panel_controls,
          checks_ack: latest.checks_ack,
          measure_override: measureOverrideOf(latest),
          chain_length: latest.chain_length ?? null,
          motorized_override: latest.motorized_override ?? null,
          deduct: latest.deduct,
          longer_chain: latest.longer_chain,
          note: latest.note,
          portal_override: latest.portal_override,
        });
        if (existing.tag_base !== latest.tag_base) await syncUnitTagIndices(unitId);
        await refreshWindows();
      }
      return;
    }

    const created = await createWindow({
      unit_id: unitId,
      tag_base: latest.tag_base ?? "",
      tag_index: 0,
      widths: latest.widths,
      height: latest.height,
      height_right: latest.height_right,
      quantity: latest.quantity,
      control_override: latest.control_override,
      mount_override: latest.mount_override,
      panel_controls: latest.panel_controls,
      checks_ack: latest.checks_ack,
      measure_override: measureOverrideOf(latest),
      chain_length: latest.chain_length ?? null,
      motorized_override: latest.motorized_override ?? null,
      deduct: latest.deduct,
      longer_chain: latest.longer_chain,
      note: latest.note,
      portal_override: latest.portal_override,
      sort_order: windowsRef.current.length,
    });
    draftRef.current = { ...draftRef.current, id: created.id };
    setDraft((d) => (d.id === null ? { ...d, id: created.id } : d));
    await syncUnitTagIndices(unitId);
    await refreshWindows();
  }

  /**
   * Pick the room. On its own that is not a measurement, so it writes nothing:
   * it used to save a row on the spot with a height borrowed from another
   * unit, and a tap followed by Back left a 0-wide blind on the unit.
   */
  function selectTag(tag: string) {
    setError(null);
    setTagChosen(true);
    const was = draftRef.current;
    // Only blinds borrow a height from the same room elsewhere: a drape has
    // two, and taping one drop is no trouble next to ordering the wrong one.
    let height = was.height;
    if (was.id === null && !isDrape(was, floor?.defaults) && (height === 0 || heightCarried === "unit")) {
      height = findPrefillHeight(tag);
      setHeightCarried(height > 0 && "unit");
    }
    draftRef.current = { ...was, tag_base: tag, height };
    setDraft((d) => ({ ...d, tag_base: tag, height }));
    // Entered before the room was picked, so it is only in the draft so far.
    const waiting = was.tag_base === null && !isEmptyDraft(was);
    writeQueueRef.current = writeQueueRef.current.then(async () => {
      if (waiting || draftRef.current.id !== null) await persistDraft();
    });
  }

  /**
   * Control side for one panel exactly as the workbook will print it — the
   * same panelControl() the exporter calls, so the button preview can never
   * disagree with column I of the factory file.
   */
  function effectivePanelControl(i: number): "L" | "R" {
    return panelControl(
      { control_override: draft.control_override, panel_controls: draft.panel_controls },
      i,
      floor?.defaults.drive ?? "R"
    );
  }

  /** Cycle one panel: floor default -> L -> R -> default. */
  function cyclePanelControl(i: number) {
    const current = draft.panel_controls[i] ?? null;
    const next: ControlOverride = current === null ? "L" : current === "L" ? "R" : null;
    const panel_controls = draft.widths.map((_, idx) =>
      idx === i ? next : (draft.panel_controls[idx] ?? null)
    );
    // All-default collapses back to an empty array so the row stays clean.
    patchDraft({ panel_controls: panel_controls.every((c) => c === null) ? [] : panel_controls });
  }

  /**
   * Mark a window's measurements as looked at. Side panels genuinely differ on
   * plenty of real bays, so the tech closes the loop rather than seeing the
   * same flag on every export. Reversible, and per window on purpose: this
   * check has caught two real miscuts.
   */
  async function acknowledgeChecks(windowId: string, ack = true) {
    const current = windows.find((x) => x.id === windowId);
    if (!current) return;
    const merged: WindowRecord = { ...current, checks_ack: ack };
    await upsertWindow(merged);
    setWindows((ws) => ws.map((x) => (x.id === windowId ? merged : x)));
    if (draftRef.current.id === windowId) patchDraft({ checks_ack: ack });
  }

  function setPanelWidth(index: number, sixteenths: number) {
    const widths = draft.widths.map((w, i) => (i === index ? sixteenths : w));
    patchDraft({ widths });
  }

  function addPanel() {
    // Field note (Mitch, 44 Charles batch 4): copying the previous width
    // into the new panel forced a Clear tap almost every time — the fraction
    // half of the keypad buffer survived typing over it. New panels start
    // empty instead.
    const widths = [...draft.widths, 0];
    patchDraft({ widths });
    setActiveField(widths.length - 1);
    setDraftSeq((n) => n + 1);
  }

  function removePanel(index: number) {
    if (draft.widths.length <= 1) return;
    const w = draft.widths[index];
    if (w > 0 && !confirm(`Remove the ${formatFraction(floorToEighth(w))} panel?`)) return;
    const widths = draft.widths.filter((_, i) => i !== index);
    // panel_controls is parallel to widths, so the removed panel's entry goes
    // with it — otherwise its control silently shifts onto the next panel
    // (found in the stress pass: removing a bay's left panel moved its "L").
    const remaining = draft.panel_controls.filter((_, i) => i !== index);
    patchDraft({
      widths,
      panel_controls: remaining.every((c) => c == null) ? [] : remaining,
    });
    setActiveField((f) => (typeof f === "string" ? f : Math.min(f, widths.length - 1)));
    // Remount the keypad: its buffer still holds the REMOVED panel's digits
    // (the index it was keyed on now names a different panel), and the next
    // digit tap would append to that dead number — 36" became 361".
    setDraftSeq((n) => n + 1);
  }

  async function handleDeleteWindow(id: string) {
    // A measurement is minutes of work on a ladder; one mis-tap on a 36px
    // button must not erase it silently.
    const w = windows.find((x) => x.id === id);
    if (!confirm(`Delete ${w ? displayLabelFor(w) : "this window"}?`)) return;
    await deleteWindow(id);
    await syncUnitTagIndices(unitId);
    await refreshWindows();
    if (draft.id === id) {
      // Full entry reset, keypad included: without the draftSeq bump the
      // keypad keeps the deleted window's digit buffer and the next tap
      // appends to it, committing a corrupted width into the blank draft.
      setDraft(blankDraft(draft.portal_override?.product));
      setEditing(false);
      setHeightCarried(false);
      setRightCarried(false);
      setActiveField(0);
      setNoteOpen(false);
      setDraftSeq((n) => n + 1);
    }
  }

  /** Open the form on a new window. On a floor with both, `product` says which form. */
  function startAdd(product?: PortalOverride["product"]) {
    setDraft({ ...blankDraft(product), tag_base: project?.building_type === "commercial" ? "" : null });
    setTagChosen(true);
    setHeightCarried(false);
    setRightCarried(false);
    setEditing(false);
    setSavedCheck(null);
    setError(null);
    setActiveField(0);
    setNoteOpen(false);
    setMoreOpen(false);
    setDraftSeq((n) => n + 1);
    setEntryOpen(true);
    requestAnimationFrame(() => window.scrollTo({ top: 0 }));
  }

  /** Back to the list, where "+ Blind" and "+ Drape" are. */
  async function closeEntry() {
    await writeQueueRef.current;
    const d = draftRef.current;
    setEditFromList(false);
    setError(null);
    setDraft(blankDraft());
    setDraftSeq((n) => n + 1);
    setEntryOpen(false);
    await dropIfEmpty(d);
    await syncUnitTagIndices(unitId);
    await refreshWindows();
  }

  function loadForEdit(w: WindowRecord) {
    setEditFromList(entryOpen === false);
    setEditing(true);
    setHeightCarried(false);
    setRightCarried(false);
    setSavedCheck(null);
    setEntryOpen(true);
    setTagChosen(true);
    // The form is at the top of the page; a blind far down the list used to
    // open it off-screen with nothing visibly changing.
    requestAnimationFrame(() => window.scrollTo({ top: 0 }));
    setDraft({
      id: w.id,
      tag_base: w.tag_base,
      widths: [...w.widths],
      height: w.height,
      height_right: w.height_right ?? null,
      quantity: w.quantity ?? 1,
      control_override: w.control_override,
      // Legacy "inside_tight" decoding lives in lib/export/shared.ts so the
      // edit form can never disagree with what the exporter writes.
      mount_override: normalizeMount(w.mount_override),
      measure_override: measureOverrideOf(w),
      // Defensive slice: rows written before the removePanel fix can carry a
      // longer array than widths; extra entries belonged to removed panels.
      panel_controls: (w.panel_controls ?? []).slice(0, w.widths.length),
      checks_ack: w.checks_ack ?? false,
      chain_length: w.chain_length ?? null,
      motorized_override: w.motorized_override ?? null,
      deduct: w.deduct,
      longer_chain: w.longer_chain,
      note: w.note,
      portal_override: w.portal_override ?? null,
    });
    setNoteOpen(Boolean(w.note));
    setMoreOpen(
      (w.quantity ?? 1) > 1 ||
        w.chain_length != null ||
        w.longer_chain ||
        w.motorized_override != null ||
        measureOverrideOf(w) !== null ||
        w.mount_override != null ||
        Boolean(w.note)
    );
    setActiveField(0);
    setError(null);
    setDraftSeq((n) => n + 1);
  }

  function handleSaveNext() {
    const drape = isDrape(draft, floor?.defaults);
    if (draft.tag_base === null) {
      setError("Pick a tag — or No tag.");
      return;
    }
    const emptyPanel = draft.widths.findIndex((w) => w <= 0);
    if (emptyPanel !== -1) {
      setError(draft.widths.length > 1 ? `Enter a width for panel ${emptyPanel + 1}.` : "Enter a width.");
      setActiveField(emptyPanel);
      return;
    }
    if (draft.height <= 0) {
      // Put the keypad on the missing field: the usual first-window slip is
      // typing the width and going straight to Save.
      setError(`Enter a height — the keypad is on ${drape ? "Height L" : "Height"} now.`);
      setActiveField("height");
      return;
    }
    if (drape && !draft.portal_override?.stacking) {
      setError("Pick the stack: Left, Split or Right.");
      setActiveField("stack");
      return;
    }
    setError(null);
    const savedId = draft.id;
    const savedLabel = draft.tag_base
      ? previewLabel()
      : `#${(savedId ? windows.findIndex((w) => w.id === savedId) : -1) + 1 || windows.length}`;
    setLastSaved(
      `${savedLabel} · ${draft.widths.map((w) => formatFraction(floorToEighth(w))).join(" + ")} × ${formatFraction(
        floorToEighth(draft.height)
      )}${
        drape
          ? `${draft.height_right ? ` / ${formatFraction(floorToEighth(draft.height_right))}` : ""} · ${stackLabel(draft.portal_override?.stacking)}`
          : ""
      }`
    );
    const check = savedId ? windowWarnings.get(savedId) : undefined;
    setSavedCheck(savedId && check ? { id: savedId, label: savedLabel, message: check.message } : null);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 2500);
    if (editFromList) {
      // Back where the edit started, on the blind that was edited.
      setEditFromList(false);
      setDraft(blankDraft());
      setActiveField(0);
      setNoteOpen(false);
      setMoreOpen(false);
      setDraftSeq((n) => n + 1);
      setEntryOpen(false);
      if (savedId) {
        requestAnimationFrame(() =>
          document.getElementById(`w-${savedId}`)?.scrollIntoView({ block: "center" })
        );
      }
      return;
    }
    setHeightCarried(draft.height > 0 && "last");
    setRightCarried(draft.height_right !== null);
    setEditing(false);
    // Deduct is under the Save bar, so it gets scrolled to; without this the
    // next blind was typed with its room and numbers off the top of the screen.
    window.scrollTo({ top: 0 });
    setDraft({
      id: null,
      // Carry the tag and height forward — rapid-fire zone-run entry (see
      // spec: office format) is then just width-tap-save repeated; the row
      // for this next window is created lazily by patchDraft on the first
      // width tap, so focus can go straight to width entry.
      tag_base: draft.tag_base,
      widths: [0],
      height: draft.height,
      height_right: draft.height_right,
      quantity: 1,
      control_override: null,
      mount_override: null,
      panel_controls: [],
      checks_ack: false,
      measure_override: null,
      chain_length: null,
      motorized_override: null,
      deduct: null,
      longer_chain: false,
      note: "",
      // The next one is the same kind; its stack is picked fresh.
      portal_override: draft.portal_override?.product ? { product: draft.portal_override.product } : null,
    });
    setActiveField(0);
    setNoteOpen(false);
    setMoreOpen(false);
    setTagChosen(false);
    setDraftSeq((n) => n + 1);
    // The confirmation on the button itself is set above — the data is
    // already durable (autosave writes on every tap), it just closes the loop
    // for someone measuring fast and not watching the header indicator.
  }

  /** Measuring finished: mark the unit done and go back to the floor, from
   * here rather than through the tile's ⋯ menu. */
  async function handleUnitDone() {
    if (!unit) return;
    await updateUnit(unit.id, { status: "done" });
    router.push(`/project/${projectId}/floor/${floorId}`);
  }

  async function handleAddPhoto(file: File | undefined) {
    if (!file || !unit) return;
    setPhotoBusy(true);
    try {
      const data = await compressImage(file);
      await createPhoto({ unit_id: unit.id, data });
      setPhotos(await listPhotos(unit.id));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleDeletePhoto(id: string) {
    await deletePhoto(id);
    setPhotoView(null);
    if (unit) setPhotos(await listPhotos(unit.id));
  }

  async function handleUnitNoteChange(note: string) {
    setUnit((u) => (u ? { ...u, note } : u));
    if (unit) await updateUnit(unit.id, { note });
  }

  /** Per-blind issue edit, straight onto the stored row (state first, so the
   * controlled note input never waits out the write — see the floor page's
   * handleDefaultsChange for the caret/autocorrect failure that causes). */
  // ---- Problems on a blind: one deficiency each (see components/window-issue)

  async function handleAddIssue(windowId: string, issue: { note: string; fault: Deficiency["fault"]; recut: boolean }) {
    if (!floor) return;
    const created = await createIssue({
      project_id: floor.project_id,
      unit_id: unitId,
      window_id: windowId,
      note: issue.note.trim(),
      fault: issue.fault,
      recut: issue.recut,
    });
    setDeficiencies((ds) => [...ds, created]);
    setIssuePanel(null);
    triggerSyncIfAvailable();
  }

  /** Typed per keystroke: state first, written without reading back. */
  function handleEditIssue(d: Deficiency) {
    setDeficiencies((ds) => ds.map((x) => (x.id === d.id ? d : x)));
    void saveIssue(d);
  }

  async function handleResolveIssue(id: string, note: string) {
    await resolveIssue(id, note);
    await reloadDeficiencies();
    setUnit((await getUnit(unitId)) ?? null);
    triggerSyncIfAvailable();
  }

  async function handleReopenIssue(id: string) {
    await reopenIssue(id);
    await reloadDeficiencies();
    triggerSyncIfAvailable();
  }

  async function handleRemoveIssue(id: string) {
    if (
      !confirm(
        "Remove this deficiency? Only if it was entered by mistake — one that was fixed should be marked fixed, so it stays as the record."
      )
    )
      return;
    setIssuePanel(null);
    await removeIssue(id);
    await reloadDeficiencies();
    setUnit((await getUnit(unitId)) ?? null);
    triggerSyncIfAvailable();
  }

  function handleIssueFixNote(id: string, note: string) {
    setDeficiencies((ds) => ds.map((x) => (x.id === id ? { ...x, fix_note: note } : x)));
    void setIssueFixNote(id, note);
  }

  /**
   * Rename this unit. The number is what the factory sheet, the install grid
   * and the PM view all key off, and nothing in the app could change it: a
   * unit typed as "1O1" stayed that way for the life of the job
   * (2026-09-15). Same duplicate check the add-unit box uses — two tiles with
   * one number on a floor is the state the merge banner exists to clean up,
   * so a rename should not be able to create it.
   */
  async function handleRenameUnit() {
    if (!unit) return;
    const next = window.prompt("Unit number / zone name", unit.number)?.trim();
    if (!next || next === unit.number) return;
    const siblings = await listUnits(floorId);
    if (siblings.some((u) => u.id !== unit.id && u.number === next)) {
      window.alert(`"${next}" already exists on this floor.`);
      return;
    }
    setUnit({ ...unit, number: next });
    await updateUnit(unit.id, { number: next });
    triggerSyncIfAvailable();
  }

  /** Clear the block from inside the unit — install mode's action sheet is
   * three taps away, and the fix usually happens right here. */
  async function handleUnblock() {
    if (!unit) return;
    setUnit((u) => (u ? { ...u, install_blocked: false, install_hold: false } : u));
    await updateUnit(unit.id, { install_blocked: false, install_hold: false });
  }

  /** Billable removal count (see MoneyCard). Clamped at 0. */
  async function handleRemovedChange(removed: number) {
    if (!unit || Number.isNaN(removed)) return;
    const clamped = Math.max(0, removed);
    setUnit((u) => (u ? { ...u, removed: clamped } : u));
    await updateUnit(unit.id, { removed: clamped });
  }

  /**
   * This blind's room came from the last one rather than from a tap. "No tag"
   * is excluded: on a zone-run floor it is the format, defaulted on purpose,
   * and flagging it on all 183 windows would be noise that teaches the eye to
   * skip amber.
   */
  const tagCarried = !tagChosen && draft.tag_base !== null && draft.tag_base !== "";

  /** Preview of the tag suffix for a real (non-empty) draft.tag_base only —
   * untagged ("No tag") windows never go through computeTagLabels; see
   * caller and components/window-tags.ts. */
  function previewLabel(): string {
    if (!draft.tag_base) return "";
    const draftId = draft.id ?? "__draft__";
    const others = windows.filter((w) => w.id !== draftId && w.tag_base !== "");
    const forCalc = [
      ...others.map((w) => ({ id: w.id, tag_base: w.tag_base, sort_order: w.sort_order, deleted: false })),
      {
        id: draftId,
        tag_base: draft.tag_base,
        sort_order: draft.id
          ? (windows.find((w) => w.id === draft.id)?.sort_order ?? windows.length)
          : windows.length,
        deleted: false,
      },
    ];
    return computeTagLabels(forCalc).get(draftId) ?? draft.tag_base;
  }

  if (!unit) return <main className="p-4 text-sm text-neutral-500">Loading…</main>;

  // Untagged windows (zone runs) never get numbered — see
  // components/window-tags.ts. Their display label is just their 1-based
  // position in the unit's (sort_order-ordered) window list.
  const windowLabels = computeTagLabels(windows.filter((w) => w.tag_base !== ""));
  function displayLabelFor(w: WindowRecord): string {
    if (w.tag_base === "") return `#${windows.findIndex((x) => x.id === w.id) + 1}`;
    return windowLabels.get(w.id) ?? w.tag_base;
  }
  const activeIsHeight = typeof activeField === "string";
  /** A drape gets its own form (components/drape-form.tsx); nothing on the blind one applies to it. */
  const drape = isDrape(draft, floor?.defaults);
  const mixed = floor?.defaults.mixed === true;
  const kind = floorKind(floor?.defaults);
  /** What the buttons call one: "blind" only where it has to be told from a drape. */
  const noun = drape ? "drape" : mixed ? "blind" : "window";

  // Problems tied to a blind show under that blind; the rest (a PM's note on
  // the unit as a whole, or a blind since deleted) show in one list up top.
  const windowIds = new Set(windows.map((w) => w.id));
  const unitLevelDeficiencies = deficiencies.filter((d) => !d.deleted && !(d.window_id && windowIds.has(d.window_id)));
  const issuesFor = (windowId: string) => deficiencies.filter((d) => !d.deleted && d.window_id === windowId);

  const liveDeficiencies = deficiencies.filter((d) => !d.deleted);
  const openCount = liveDeficiencies.filter(deficiencyOpen).length;
  const fixedCount = liveDeficiencies.length - openCount;
  // Blocked the way the install grid shows it (components/status isBlocked):
  // by hand, or installed with a deficiency still open. Only the first can
  // be undone with Unblock; the second clears itself as the last one is
  // marked fixed, so it gets no button that would seem to do nothing.
  const outstanding = openCount > 0 || windows.some(legacyIssueOpen);
  const blocked = isBlocked(unit, outstanding);
  const blockedByDeficiencies = outstanding && installOf(unit) !== null;
  const canUnblock = blockedOf(unit) && !blockedByDeficiencies;

  /** The first open deficiency, in the order the screen lists them. */
  function scrollToFirstOpen() {
    const byAge = (a: Deficiency, b: Deficiency) => a.raised_at.localeCompare(b.raised_at);
    const first =
      unitLevelDeficiencies.filter(deficiencyOpen).sort(byAge)[0] ??
      windows.map((w) => issuesFor(w.id).filter(deficiencyOpen).sort(byAge)[0]).find(Boolean);
    if (first) document.getElementById(`d-${first.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // The same handlers for a blind's list and the whole-unit one, so a fix
  // note typed on either is saved the same way.
  const issueHandlers = {
    panel: issuePanel,
    onPanel: setIssuePanel,
    onEdit: handleEditIssue,
    onResolve: (id: string, note: string) => void handleResolveIssue(id, note),
    onReopen: (id: string) => void handleReopenIssue(id),
    onRemove: (id: string) => void handleRemoveIssue(id),
    onFixNote: handleIssueFixNote,
  };

  // Bays measured as separate windows (LR1 Dl | LR2 | LR3 Dr), totalled the
  // same way a multi-panel window is. Uses the draft's live values so the
  // total moves as the window being edited does.
  const wallRuns = findWallRuns(
    windows.filter((w) => !isDrape(w, floor?.defaults)).map((w) =>
      w.id === draft.id
        ? { ...w, tag_base: draft.tag_base ?? w.tag_base, deduct: draft.deduct, widths: draft.widths }
        : w
    )
  );
  const runEndingAt = new Map(wallRuns.map((r) => [r.ids[r.ids.length - 1], r]));
  const draftRun = draft.id ? wallRuns.find((r) => r.ids.includes(draft.id as string)) : undefined;
  function runLabel(r: WallRun): string {
    const first = windows.find((w) => w.id === r.ids[0]);
    const last = windows.find((w) => w.id === r.ids[r.ids.length - 1]);
    return first && last ? `${displayLabelFor(first)}–${displayLabelFor(last)}` : "";
  }

  // The per-window checks plus this floor's room-tag check, narrowed to the
  // blind it anchors on here — so whatever put the ⚠ on this unit's tile is
  // visible on the row that can answer it, next to "Looks right".
  //
  // The room-tag check waits until you are reviewing, not measuring. A unit
  // is measured one room at a time: three LR blinds in, the bedroom is still
  // ahead of you, and "all 3 blinds here are tagged LR" at that moment is
  // noise — the kind that teaches a thumb to hit "Looks right" without
  // reading, which then silences the check on this unit for good. While the
  // entry form is up, the carried-tag amber state on the tag chips is the
  // in-the-moment guard; this one is for coming back to the unit, which is
  // exactly where the floor tile's ⚠ sends you.
  const reviewing = entryOpen === false;
  const windowWarnings = new Map<string, MeasurementWarning>(
    (unit
      ? [
          // The one on the keypad right now is not missing a size, it is
          // getting one.
          ...checkUnitWindows(unit, windows, floor?.defaults).filter(
            (w) => !(w.missing && entryOpen && w.window_id === draft.id)
          ),
          ...(reviewing
            ? checkFloorTagSpread([...siblingGroups, { unit, windows }], floor?.defaults).filter((w) =>
                windows.some((own) => own.id === w.window_id)
              )
            : []),
        ]
      : []
    ).map((w) => [w.window_id, w])
  );

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 pb-8 short:gap-2">
      {/* Sticky, mirroring the floating Save button at the bottom: after
          finishing a window mid-scroll, back is always one tap away. Full
          bleed over the page padding so content slides underneath. */}
      <header className="safe-sticky-top sticky z-20 -mx-4 flex items-center gap-3 bg-white/95 px-4 pb-3 backdrop-blur dark:bg-neutral-950/95">
        <BackButton href={`/project/${projectId}/floor/${floorId}`} label="Back to the floor" />
        <div className="min-w-0 flex-1">
          {/* Full unit number / zone label, no truncation — the floor
              grid's tiles are where long labels ("L1- Snake Corridor")
              get ellipsis-truncated instead. Tapping the name renames the
              unit: it is where anyone looks for it, and it costs no room in
              a header that already carries the floor and the saved flag. */}
          <button
            type="button"
            onClick={() => void handleRenameUnit()}
            className="flex min-h-11 items-center gap-1.5 text-left"
          >
            <h1 className="text-xl font-semibold break-words">Unit {unit.number}</h1>
            <Icon name="note" size={14} className="shrink-0 text-neutral-500" />
          </button>
          {floor && (
            <div className="truncate text-sm text-neutral-500">
              {floor.label}
              {entryOpen && unit.note.trim() && (
                <b className="font-semibold text-neutral-800 dark:text-neutral-200"> · {unit.note.trim()}</b>
              )}
            </div>
          )}
        </div>
        {draft.id && (
          <span className="shrink-0 text-xs text-emerald-700 dark:text-emerald-400">✓ saved</span>
        )}
        {/* The busiest screen in the app gets a way in to the guide, at the
            point of need. Quiet on purpose: it is for the first week. */}
        <Link
          href={entryOpen && drape ? "/help#drapes" : "/help#measuring"}
          aria-label={entryOpen && drape ? "How to measure drapes" : "How to measure"}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-neutral-500 active:bg-neutral-200 dark:active:bg-neutral-800"
        >
          <Icon name="help" size={20} />
        </Link>
      </header>

      {/* Confirms the block for someone who just tapped Blocked in install
          mode and was brought straight here, and says what finishes it. */}
      {blocked && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100">
          <Icon name="alert" size={18} className="shrink-0 self-start" />
          <span className="flex-1">
            {openCount === 0 && blockedOf(unit) && unit.note.trim() ? (
              <>
                <b>Blocked</b> — {unit.note.trim()}
              </>
            ) : openCount > 0 ? (
              <>
                <b>Blocked</b> — {plural(openCount, "deficiency", "deficiencies")} open below. Mark{" "}
                {openCount === 1 ? "it" : "them"} fixed to finish the unit.
              </>
            ) : (
              <>
                <b>Blocked.</b> Say why in the unit note, or add a deficiency on the {kind === "both" ? "blind or drape" : kind === "drapery" ? "drape" : "blind"} that&apos;s wrong.
              </>
            )}
            {blockedOf(unit) && unit.note.trim() && openCount > 0 && (
              <span className="mt-0.5 block">On hold: {unit.note.trim()}</span>
            )}
          </span>
          {canUnblock && (
            <button
              type="button"
              onClick={() => void handleUnblock()}
              className="min-h-11 shrink-0 rounded-lg bg-amber-700 px-4 text-sm font-semibold text-white active:bg-amber-800"
            >
              Unblock
            </button>
          )}
        </div>
      )}

      {/* While measuring, the note sits below the keypad instead: up here it
          cost the row that kept the fraction keys clear of the Save bar. Its
          words are in the header meanwhile. */}
      {(!entryOpen || unitNoteOpen) && (
      <button
        type="button"
        onClick={() => setUnitNoteOpen((v) => !v)}
        className="flex min-h-11 items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-left text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
      >
        <Icon name="note" className="text-neutral-500" />
        <span className="flex-1 truncate">{unit.note || "Add a note for this unit"}</span>
        <span className="shrink-0 text-xs text-blue-600">Edit</span>
      </button>
      )}
      {unitNoteOpen && (
        <div className="flex flex-col gap-2">
          <textarea
            value={unit.note}
            onChange={(e) => handleUnitNoteChange(e.target.value)}
            placeholder="e.g. shim, needs fascia, PRIORITY"
            rows={2}
            autoFocus
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
          {/* A textarea gives the iOS home-screen app no keyboard dismiss
              key of its own; this is it. */}
          <button
            type="button"
            onClick={() => setUnitNoteOpen(false)}
            className="min-h-11 self-end rounded-lg bg-neutral-100 px-4 text-sm font-medium dark:bg-neutral-800"
          >
            Done
          </button>
        </div>
      )}

      {/* Old blinds taken down here — feeds the project Money card's removal
          line. Direct input beside the steppers: a 36-blind side of Four
          Seasons shouldn't take 36 taps. */}
      {/* Install-phase bookkeeping; hidden while measuring a unit that has
          none recorded, so the entry screen keeps the keypad above the fold. */}
      {(entryOpen === false || (unit.removed ?? 0) > 0) && (
      <div className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300">
        <Icon name="trash" className="text-neutral-500" />
        <span className="flex-1">Old blinds removed</span>
        <button
          type="button"
          onClick={() => void handleRemovedChange((unit.removed ?? 0) - 1)}
          disabled={(unit.removed ?? 0) === 0}
          aria-label="One less removed"
          className="min-h-11 min-w-11 rounded-lg bg-neutral-100 text-base disabled:opacity-40 dark:bg-neutral-800"
        >
          −
        </button>
        <input
          value={unit.removed ?? 0}
          onChange={(e) => {
            const n = parseInt(e.target.value, 10);
            void handleRemovedChange(Number.isNaN(n) ? 0 : n);
          }}
          inputMode="numeric"
          aria-label="Old blinds removed"
          className="min-h-11 w-12 rounded-lg border border-neutral-300 text-center tabular-nums dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button
          type="button"
          onClick={() => void handleRemovedChange((unit.removed ?? 0) + 1)}
          aria-label="One more removed"
          className="min-h-11 min-w-11 rounded-lg bg-neutral-100 text-base dark:bg-neutral-800"
        >
          +
        </button>
      </div>
      )}

      {/* The camera is always here: a photo of a problem is the fastest note
          there is, and it used to hide until the text note was opened. */}
      {(photos.length > 0 || unitNoteOpen || entryOpen === false) && (
        <div className="flex flex-wrap items-center gap-2">
          {photos.map((ph) => (
            <button
              key={ph.id}
              type="button"
              onClick={() => setPhotoView(ph)}
              className="h-16 w-16 overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ph.data} alt="Unit note photo" className="h-full w-full object-cover" />
            </button>
          ))}
          {/* Two ways in. `capture` opens the camera directly — right for a
              photo taken on the spot — but on iOS it also means the camera
              ONLY: no photo library. A picture already on the phone (taken
              with the Camera app, or of a blind on another floor) had no way
              to be attached at all (2026-09-10). The second button is the
              same input without `capture`, which is the library picker. */}
          {/* One button. Without `capture`, iOS offers Take Photo / Photo
              Library / Choose File itself, so a second camera-only button
              was a duplicate (Mitch, 2026-10-03). */}
          <label
            aria-label="Add a photo"
            className="flex h-16 w-16 cursor-pointer items-center justify-center rounded-lg border border-dashed border-neutral-300 text-2xl text-neutral-500 dark:border-neutral-700"
          >
            {photoBusy ? "…" : <Icon name="camera" size={24} />}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={photoBusy}
              onChange={(e) => {
                void handleAddPhoto(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}

      {photoView && (
        <Sheet label="Photo" onClose={() => setPhotoView(null)} className="max-w-lg items-center self-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photoView.data}
            alt="Unit note photo"
            className="max-h-[75dvh] max-w-full rounded-lg object-contain"
          />
          <div className="mt-4 flex gap-3">
            <button
              type="button"
              onClick={() => {
                if (confirm("Delete this photo? It can't be brought back.")) void handleDeletePhoto(photoView.id);
              }}
              className="min-h-11 rounded-lg bg-red-600 px-4 text-sm font-medium text-white"
            >
              Delete photo
            </button>
            <button
              type="button"
              onClick={() => setPhotoView(null)}
              className="min-h-11 rounded-lg bg-neutral-700 px-4 text-sm font-medium text-white"
            >
              Close
            </button>
          </div>
        </Sheet>
      )}

      {entryOpen && (
        <>
      {mixed && (
        // One row carrying what the line under the tags says elsewhere: a
        // second row here pushed the fraction keys under the Save bar.
        <div className="-my-1 flex items-center gap-3">
          <div
            className={`flex min-h-11 min-w-0 flex-1 flex-col justify-center ${
              tagCarried
                ? "rounded-lg border border-amber-400 bg-amber-50 px-2 text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-200"
                : ""
            }`}
          >
            <h2 className="text-base leading-tight font-semibold">
              {editing ? "Edit" : "New"} {noun}
            </h2>
            {draft.tag_base === null ? (
              <span className={`text-xs ${isEmptyDraft(draft) ? "text-neutral-500" : "font-semibold text-amber-800 dark:text-amber-300"}`}>
                Pick a room{isEmptyDraft(draft) ? "" : " to save this"}
              </span>
            ) : (
              <span className="truncate text-xs">
                {tagCarried && <>Still {draft.tag_base}, </>}
                {editing ? "" : "saves as "}
                <span className="font-mono font-semibold">
                  {draft.tag_base === "" ? unit.number : `${unit.number}-${previewLabel()}`}
                </span>
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void closeEntry()}
            className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm font-medium dark:bg-neutral-800"
          >
            Back to list
          </button>
        </div>
      )}
      {/* One scrolling row, never a wrap: a second row of chips is what pushed
          the fraction keys under the Save bar on a 375x812 phone. */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]">
        {/* Room tag is optional — office/zone-run jobs enter dozens of
            untagged windows in walking order. */}
        <button
          type="button"
          onClick={() => selectTag("")}
          aria-pressed={draft.tag_base === ""}
          className={`min-h-11 shrink-0 rounded-full border border-dashed px-4 text-sm font-medium ${
            draft.tag_base === ""
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-neutral-300 bg-white text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400"
          }`}
        >
          No tag
        </button>
        {(project?.tag_chips ?? []).map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => selectTag(tag)}
            aria-pressed={draft.tag_base === tag}
            className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium ${
              draft.tag_base === tag
                ? tagCarried
                  ? "border-amber-500 bg-amber-100 text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-200"
                  : "border-blue-600 bg-blue-600 text-white"
                : "border-neutral-300 bg-white text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
            }`}
          >
            {tag}
          </button>
        ))}
      </div>
      {!mixed &&
        (draft.tag_base === null ? (
          // Numbers typed before a room are not stored anywhere yet.
          <div
            className={`-my-1 flex min-h-7 items-center text-sm ${
              isEmptyDraft(draft) ? "text-neutral-500" : "font-semibold text-amber-800 dark:text-amber-300"
            }`}
          >
            Pick a room{isEmptyDraft(draft) ? "" : " to save this"}
          </div>
        ) : tagCarried ? (
          /* The room is the one thing here that no measurement can catch
             later: a wrong width looks wrong, a bedroom labelled LR looks
             like a living room. So it gets the loud treatment until it is
             confirmed, while a width tap or Save leaves it exactly as fast
             as before. */
          <div className="-my-1 flex min-h-7 items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-2 text-[13px] leading-tight text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-200">
            <Icon name="alert" size={14} className="shrink-0" />
            <span className="min-w-0 flex-1">
              Still <b>{draft.tag_base}</b> — saves as{" "}
              <span className="font-mono font-semibold">{`${unit.number}-${previewLabel()}`}</span>. Tap a
              room to change.
            </span>
          </div>
        ) : (
          <div className="-my-1 flex min-h-7 items-center text-sm text-neutral-500">
            <span>
              {editing ? "Editing " : "Will save as "}
              <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">
                {draft.tag_base === "" ? unit.number : `${unit.number}-${previewLabel()}`}
              </span>
            </span>
          </div>
        ))}

      {/* The check on the blind just saved, here rather than only on its row
          below the fold: a dropped digit is cheapest to fix while the tape is
          still on the window. */}
      {savedCheck && windowWarnings.has(savedCheck.id) && (
        <div className="flex items-center gap-1 rounded-lg bg-neutral-100 py-1 pl-3 pr-1 dark:bg-neutral-800/70">
          <div className="flex-1 text-xs text-neutral-700 dark:text-neutral-300">
            <span className="font-semibold">Check {savedCheck.label}:</span> {savedCheck.message}
          </div>
          <button
            type="button"
            onClick={() => {
              const w = windows.find((x) => x.id === savedCheck.id);
              if (w) loadForEdit(w);
            }}
            className="min-h-11 shrink-0 rounded-lg px-3 text-sm font-semibold text-blue-600"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => {
              void acknowledgeChecks(savedCheck.id);
              setSavedCheck(null);
            }}
            className="min-h-11 shrink-0 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-medium text-neutral-800 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200"
          >
            Looks right
          </button>
        </div>
      )}

      {drape ? (
        <DrapeForm
          values={{
            width: draft.widths[0] ?? 0,
            height: draft.height,
            height_right: draft.height_right,
            stacking: draft.portal_override?.stacking ?? null,
            note: draft.note,
          }}
          field={typeof activeField === "number" ? "width" : activeField}
          carried={{ height: heightCarried !== false, height_right: rightCarried }}
          draftSeq={draftSeq}
          onField={(field) => {
            setActiveField(field === "width" ? 0 : field);
            if (field === "height") setHeightCarried(false);
            if (field === "height_right") setRightCarried(false);
          }}
          onChange={({ width, stacking, ...rest }) => {
            setError(null);
            patchDraft({
              ...rest,
              ...(width !== undefined && { widths: [width] }),
              ...(stacking !== undefined && {
                portal_override: { ...draft.portal_override, stacking: stacking ?? undefined },
              }),
            });
          }}
        />
      ) : (
      <>
      <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
        <button
          type="button"
          onClick={() => setActiveField(typeof activeField === "number" ? activeField : 0)}
          aria-pressed={!activeIsHeight}
          className={`min-h-11 flex-1 text-sm font-medium ${
            !activeIsHeight ? "bg-blue-600 text-white" : "bg-white dark:bg-neutral-900"
          }`}
        >
          Width
          {draft.widths.some((w) => w > 0) && (
            <span className="ml-1.5 font-mono font-semibold">
              {draft.widths.length > 1
                ? formatFraction(totalWidth(draft.widths))
                : formatFraction(floorToEighth(draft.widths[0]))}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveField("height");
            setHeightCarried(false);
          }}
          aria-pressed={activeField === "height"}
          className={`min-h-11 flex-1 text-sm font-medium ${
            activeField === "height" ? "bg-blue-600 text-white" : "bg-white dark:bg-neutral-900"
          }`}
        >
          Height
          {draft.height > 0 && (
            <span className="ml-1.5 font-mono font-semibold">{formatFraction(floorToEighth(draft.height))}</span>
          )}
          {heightCarried && draft.height > 0 && !activeIsHeight && (
            <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-900/60 dark:text-amber-100">
              {heightCarried === "unit" ? "from another unit" : "same as last"}
            </span>
          )}
        </button>
      </div>

      {/* Stays in Height mode, dimmed: hiding it moved the keypad by almost
          exactly one key row between Width and Height, so "4" sat where "1"
          had been. A tap on a panel goes back to its width. */}
      {(
        <div className={`flex flex-wrap items-center gap-2 ${activeIsHeight ? "opacity-60" : ""}`}>
          {draft.widths.map((w, i) => (
            <div
              key={i}
              className={`flex items-center rounded-full border text-sm ${
                activeField === i
                  ? "border-blue-600 bg-blue-50 dark:bg-blue-950"
                  : "border-neutral-300 dark:border-neutral-700"
              }`}
            >
              <button type="button" onClick={() => setActiveField(i)} className="min-h-11 min-w-11 px-3 font-mono">
                {formatFraction(floorToEighth(w))}
              </button>
              {draft.widths.length > 1 && (
                <button
                  type="button"
                  onClick={() => removePanel(i)}
                  aria-label={`Remove panel ${i + 1}`}
                  className="min-h-11 min-w-11 rounded-full text-lg text-neutral-500"
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={addPanel}
            className="min-h-11 rounded-full bg-neutral-100 px-4 text-sm font-medium dark:bg-neutral-800"
          >
            + panel
          </button>
          {/* The whole wall, so it can be taped once and compared: a panel
              short on each side looks fine panel by panel and only shows in
              the total (Arbour L8, 2026-10). */}
          {draft.widths.length > 1 && (
            <div className="basis-full text-sm">
              <span className="text-neutral-500">Total width </span>
              <span className="font-mono font-semibold">
                {draft.widths.every((w) => w > 0) ? formatFraction(totalWidth(draft.widths)) : "—"}
              </span>
              <span className="text-neutral-500"> — tape the whole wall to check it</span>
            </div>
          )}
          {draft.widths.length === 1 && draftRun && (
            <div className="basis-full text-sm">
              <span className="text-neutral-500">Total width {runLabel(draftRun)} </span>
              <span className="font-mono font-semibold">{formatFraction(draftRun.total)}</span>
              <span className="text-neutral-500"> — tape the whole wall to check it</span>
            </div>
          )}
        </div>
      )}

      <Keypad
        // Remount (not just re-render) whenever the *target* changes — which
        // window is loaded, and which field/panel within it — so the keypad
        // always seeds its digit buffer fresh instead of reconciling stale
        // typing state against a different value (see Keypad's docstring).
        key={`${draftSeq}-${activeIsHeight ? "height" : `width-${activeField}`}`}
        valueSixteenths={typeof activeField === "number" ? (draft.widths[activeField] ?? 0) : draft.height}
        onChange={(v) => (typeof activeField === "number" ? setPanelWidth(activeField, v) : patchDraft({ height: v }))}
        precision={precision}
        onPrecisionChange={setPrecision}
      />

      <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
        <div>
          <div className="mb-1 text-xs text-neutral-500">Deduct</div>
          <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
            {DEDUCT_OPTIONS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => patchDraft({ deduct: draft.deduct === value ? null : value })}
                aria-pressed={draft.deduct === value}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  draft.deduct === value ? "bg-blue-600 text-white" : "bg-white dark:bg-neutral-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {draft.widths.length > 1 && draft.deduct && (
            <p className="mt-1 text-xs text-neutral-500">
              {draft.deduct === "D"
                ? "Bay: left edge comes off the left panel, right edge off the right panel — middle panels untouched."
                : draft.deduct === "Dl"
                  ? "Bay: comes off the left panel only."
                  : "Bay: comes off the right panel only."}
            </p>
          )}
        </div>

        {project?.building_type === "residential" && draft.widths.length > 1 && (
          <div>
            <div className="mb-1 text-xs text-neutral-500">
              Control per panel <span className="text-neutral-500">(tap to change)</span>
            </div>
            {/* Scrolls sideways rather than shrinking: six panels at 375px
                squeezed each button to 46px and the labels became unreadable. */}
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {draft.widths.map((_, i) => {
                const own = draft.panel_controls[i] ?? null;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => cyclePanelControl(i)}
                    className={`min-h-11 min-w-16 shrink-0 rounded-lg border px-2 text-sm font-medium ${
                      own
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-neutral-300 bg-white text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400"
                    }`}
                  >
                    P{i + 1} · {effectivePanelControl(i)}
                    {own ? "" : <span className="opacity-60"> dflt</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={draft.control_override === "L"}
            onChange={() => patchDraft({ control_override: draft.control_override === "L" ? null : "L" })}
            className="h-5 w-5"
          />
          <span className="text-sm">Left control</span>
        </label>

        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className="flex min-h-11 w-full items-center justify-between rounded-lg bg-neutral-50 px-3 text-left text-sm dark:bg-neutral-800/60"
        >
          <span className="font-medium">
            {moreOpen ? "Fewer options" : "More options"}
            {!moreOpen && advancedSummary(draft).length > 0 && (
              <span className="ml-2 font-normal text-blue-700 dark:text-blue-300">
                {advancedSummary(draft).join(" · ")}
              </span>
            )}
          </span>
          <span className="text-neutral-500">{moreOpen ? "▴" : "▾"}</span>
        </button>

        {moreOpen && (
        <>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={draft.longer_chain}
            disabled={draft.chain_length !== null}
            onChange={() => patchDraft({ longer_chain: !draft.longer_chain })}
            className="h-5 w-5 disabled:opacity-40"
          />
          <span className={`text-sm ${draft.chain_length !== null ? "text-neutral-500" : ""}`}>
            Longer chain
            {draft.chain_length !== null && (
              <span className="text-xs"> — replaced by the {draft.chain_length}&quot; length below</span>
            )}
          </span>
        </label>

        <div>
          <div className="mb-1 text-xs text-neutral-500">Measure (this window only)</div>
          {/* The factory's two conventions plus inherit and an explicit
              "don't note this one". Finished was missing here until
              2026-09-15: the override was a boolean, so a finished window on
              a tight floor could not be recorded at all. */}
          <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
            {(
              [
                [null, "Floor default"],
                ["tight", "Tight"],
                ["finished", "Finished"],
                ["none", "Not noted"],
              ] as Array<[MeasureOverride, string]>
            ).map(([m, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => patchDraft({ measure_override: m })}
                aria-pressed={draft.measure_override === m}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  draft.measure_override === m
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 text-xs text-neutral-500">Mount (this window only)</div>
          <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
            {(
              [
                [null, "Floor default"],
                ["inside", "Inside"],
                ["outside", "Outside"],
              ] as Array<[MountType, string]>
            ).map(([mount, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => patchDraft({ mount_override: mount })}
                aria-pressed={draft.mount_override === mount}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  draft.mount_override === mount
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 text-xs text-neutral-500">Motorized (this window only)</div>
          <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
            {(
              [
                [null, "Floor default"],
                [true, "Motorized"],
                [false, "Not motorized"],
              ] as Array<[boolean | null, string]>
            ).map(([motor, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => patchDraft({ motorized_override: motor })}
                aria-pressed={draft.motorized_override === motor}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  draft.motorized_override === motor
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-h-11 items-center gap-3">
          <span className="text-sm">Chain</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            value={draft.chain_length ?? ""}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              patchDraft({ chain_length: Number.isFinite(n) && n > 0 ? n : null });
            }}
            placeholder="inches"
            className="min-h-11 w-24 rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
          <span className="text-xs text-neutral-500">
            {draft.chain_length
              ? "goes in the Chain column"
              : "blank = not specified"}
          </span>
        </div>

        <div className="flex min-h-11 items-center gap-3">
          <span className="text-sm">Quantity</span>
          <button
            type="button"
            onClick={() => patchDraft({ quantity: Math.max(1, draft.quantity - 1) })}
            className="min-h-11 min-w-11 rounded-lg bg-neutral-100 text-lg font-medium dark:bg-neutral-800"
            aria-label="Fewer"
          >
            −
          </button>
          <input
            type="text"
            inputMode="numeric"
            value={draft.quantity}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "");
              patchDraft({ quantity: v === "" ? 1 : Math.max(1, parseInt(v, 10)) });
            }}
            className="min-h-11 w-14 rounded-lg border border-neutral-300 text-center tabular-nums dark:border-neutral-700 dark:bg-neutral-900"
            aria-label="Quantity of identical blinds"
          />
          <button
            type="button"
            onClick={() => patchDraft({ quantity: draft.quantity + 1 })}
            className="min-h-11 min-w-11 rounded-lg bg-neutral-100 text-lg font-medium dark:bg-neutral-800"
            aria-label="More"
          >
            +
          </button>
          {draft.quantity > 1 && (
            <span className="text-xs text-neutral-500">identical blinds</span>
          )}
        </div>

        {noteOpen || draft.note ? (
          <div>
            <div className="mb-1 text-xs text-neutral-500">Note</div>
            <input
              type="text"
              value={draft.note}
              onChange={(e) => patchDraft({ note: e.target.value })}
              placeholder="e.g. corner reduction"
              className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setNoteOpen(true)}
            className="min-h-11 self-start rounded-lg bg-neutral-100 px-3 text-sm font-medium dark:bg-neutral-800"
          >
            + Note
          </button>
        )}
        </>
        )}
      </div>
      </>
      )}

      {!unitNoteOpen && (
      <button
        type="button"
        onClick={() => setUnitNoteOpen((v) => !v)}
        className="flex min-h-11 items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-left text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
      >
        <Icon name="note" className="text-neutral-500" />
        <span className="flex-1 truncate">{unit.note || "Add a note for this unit"}</span>
        <span className="shrink-0 text-xs text-blue-600">Edit</span>
      </button>
      )}

      {issuePanel === null && (
      <BottomBar variant="floating">
        <div className="flex w-full flex-col gap-1.5">
          {/* Above the button, not at the foot of the page: down there it was
              off-screen and Save looked like a dead tap. */}
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white shadow-lg"
            >
              {error}
            </div>
          )}
          <button
            type="button"
            onClick={handleSaveNext}
            aria-live="polite"
            className={`min-h-14 w-full rounded-xl px-3 text-base font-semibold text-white shadow-lg transition-colors ${
              justSaved && !error ? "bg-emerald-700" : "bg-blue-600 active:bg-blue-700"
            }`}
          >
            {justSaved && !error
              ? `✓ Saved ${lastSaved}`
              : editFromList
                ? "Done — back to the list"
                : `Save · next ${noun}`}
          </button>
        </div>
      </BottomBar>
      )}
        </>
      )}

      {/* Clearance for the floating bar below (Save, or + Add window). That bar
          is sticky and deliberately rides over this list — but at the very end
          of the scroll the last row cleared it by only 29px on a 390x844
          screen, and by nothing at all on a phone whose home-indicator inset
          makes the bar taller: the last blind sat under the button, with its
          ⚠ and Edit unreachable (field report, 2026-10-05, a unit whose LR3
          could not be opened). The padding is the bar's own height, so what
          the bar covers at rest is empty space rather than a window. */}
      {/* Clearance for the floating Save bar, which is fixed to the bottom of
          the screen and deliberately rides over this list while you scroll.
          Only while the entry form is open: that bar's own spacer sits ABOVE
          the list, so without this the last blind ends up under the button
          with its ⚠ and Edit unreachable (field report, 2026-10-05). With the
          form closed, the "+ Add window" bar below the list brings its own
          spacer and this would just be dead space. */}
      <div
        className={`flex flex-col gap-2 ${
          entryOpen ? "pb-[calc(6rem+env(safe-area-inset-bottom))]" : ""
        }`}
      >
        {/* Where the unit stands on deficiencies, in one line, before the
            rows that hold them — on a 12-blind unit the open ones could be
            three screens down. */}
        {openCount > 0 ? (
          <button
            type="button"
            onClick={scrollToFirstOpen}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-amber-400 bg-amber-100 px-3 text-left text-sm font-semibold text-amber-950 active:bg-amber-200 dark:border-amber-600 dark:bg-amber-900/50 dark:text-amber-100"
          >
            <Icon name="alert" size={18} />
            <span className="flex-1">
              {plural(openCount, "deficiency", "deficiencies")} to fix
              {fixedCount > 0 && <span className="font-normal"> · {fixedCount} fixed</span>}
            </span>
            <span aria-hidden>›</span>
          </button>
        ) : fixedCount > 0 ? (
          <div className="flex min-h-11 items-center gap-2 rounded-lg bg-emerald-50 px-3 text-sm font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
            <Icon name="check-circle" size={18} />
            All deficiencies fixed
          </div>
        ) : null}

        {/* A deficiency on no blind — a PM's note on the unit as a whole, or
            one whose blind was since deleted — gets the same rows and the
            same fix as a blind's, so its "what was done" is kept too. */}
        {unitLevelDeficiencies.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h2 className="text-sm font-semibold text-neutral-500">Deficiencies on the whole unit</h2>
            <BlindIssues
              issues={unitLevelDeficiencies}
              windowId={null}
              placeLabel={(d) => (d.window_id ? "Since deleted" : null)}
              {...issueHandlers}
            />
          </div>
        )}

        <h2 className="text-sm font-semibold text-neutral-500">
          This unit&apos;s {kind === "both" ? "blinds and drapes" : kind === "drapery" ? "drapes" : "windows"}
        </h2>
        {windowWarnings.size > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-neutral-300 bg-neutral-50 p-2 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
            <RulerIcon className="mt-px text-neutral-500" />
            <span>
              <b>{plural(windowWarnings.size, "measurement", "measurements")} to double-check</b> below — Edit
              to fix, or Looks right if it&apos;s really like that.
            </span>
          </div>
        )}
        {windows.length === 0 && <div className="text-sm text-neutral-500">None yet.</div>}
        {windows.map((w) => {
          const issues = issuesFor(w.id);
          // Amber is a blind with something still to fix. A measurement
          // check stays neutral: it is a question, not a fault.
          const hasOpen = issues.some(deficiencyOpen);
          return (
          <div
            key={w.id}
            id={`w-${w.id}`}
            className={`flex flex-col gap-2 rounded-lg border p-3 text-sm transition-shadow ${
              hasOpen
                ? "border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-950/30"
                : draft.id === w.id
                  ? "border-blue-600"
                  : "border-neutral-200 dark:border-neutral-800"
            }`}
          >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              {/* Everything this blind does differently, as badges. They live
                  behind "More options" when you set them, so without this row
                  a finished, outside-mounted, left-control blind reads exactly
                  like its neighbours (field note, 2026-09-15). Wraps rather
                  than truncating — a bay can legitimately carry five. */}
              <div className="flex flex-wrap items-center gap-1.5 font-medium">
                {displayLabelFor(w)}
                {/* Said out loud wherever a floor could hold either. */}
                {(mixed || isDrape(w, floor?.defaults) !== (kind === "drapery")) && (
                  <span className="rounded bg-neutral-200 px-1.5 py-0.5 text-[11px] font-semibold dark:bg-neutral-700">
                    {isDrape(w, floor?.defaults) ? "Drape" : "Blind"}
                  </span>
                )}
                <WindowBadges window={w} defaults={floor?.defaults} />
              </div>
              <div className="text-neutral-500">
                {w.widths.map((width) => formatFraction(floorToEighth(width))).join(" + ")} ×{" "}
                {formatFraction(floorToEighth(w.height))}
                {isDrape(w, floor?.defaults) && w.height_right != null && ` / ${formatFraction(floorToEighth(w.height_right))}`}
                {(w.quantity ?? 1) > 1 && (
                  <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                    ×{w.quantity}
                  </span>
                )}
              </div>
              {w.widths.length > 1 && (
                <div className="text-neutral-500">
                  Total width{" "}
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    {formatFraction(totalWidth(w.widths))}
                  </span>
                </div>
              )}
              {runEndingAt.has(w.id) && (
                <div className="text-neutral-500">
                  Total width {runLabel(runEndingAt.get(w.id) as WallRun)}{" "}
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    {formatFraction((runEndingAt.get(w.id) as WallRun).total)}
                  </span>
                </div>
              )}
            </div>
            {/* Adding a deficiency moved to its own labelled button below,
                so the pair here is only about the measurement. */}
            <div className="flex shrink-0 gap-3">
              <button
                type="button"
                onClick={() => loadForEdit(w)}
                className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm font-medium dark:bg-neutral-800"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => handleDeleteWindow(w.id)}
                className="min-h-11 rounded-lg bg-red-50 px-3 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300"
              >
                Delete
              </button>
            </div>
          </div>
          {windowWarnings.has(w.id) && (
            <div className="flex items-center gap-2 rounded-lg bg-neutral-100 py-1 pl-3 pr-1 dark:bg-neutral-800/70">
              <RulerIcon className="text-neutral-500" />
              <div className="flex-1 text-xs text-neutral-700 dark:text-neutral-300">
                <span className="font-semibold">Check:</span> {windowWarnings.get(w.id)?.message}
              </div>
              {!windowWarnings.get(w.id)?.missing && (
                <button
                  type="button"
                  onClick={() => void acknowledgeChecks(w.id)}
                  className="min-h-11 shrink-0 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-medium text-neutral-800 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200"
                >
                  Looks right
                </button>
              )}
            </div>
          )}
          {w.checks_ack && (
            <button
              type="button"
              onClick={() => void acknowledgeChecks(w.id, false)}
              className="min-h-11 self-start text-sm text-neutral-500 underline decoration-dotted underline-offset-2"
            >
              Checked, looks right · Turn checks back on
            </button>
          )}
          <BlindIssues
            issues={issues}
            windowId={w.id}
            drape={isDrape(w, floor?.defaults)}
            onAdd={(issue) => void handleAddIssue(w.id, issue)}
            {...issueHandlers}
          />
          </div>
          );
        })}
      </div>

      {/* Not while a deficiency is open: the bar floats over the list, and
          on a short phone it sat right on top of ✓ Mark fixed. */}
      {entryOpen === false && issuePanel === null && (
        <BottomBar variant="floating">
          <div className="flex w-full flex-col gap-1.5">
            {justSaved && lastSaved && (
              <div
                role="status"
                className="self-center rounded-full bg-emerald-700 px-3 py-1 text-sm font-semibold text-white shadow-lg"
              >
                ✓ Saved {lastSaved}
              </div>
            )}
            <div className="flex w-full flex-wrap gap-2">
              {(mixed
                ? ([["roller", "+ Blind"], ["drapery", "+ Drape"]] as const)
                : ([[undefined, kind === "drapery" ? "+ Add drape" : "+ Add window"]] as const)
              ).map(([product, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => startAdd(product)}
                  className="min-h-14 flex-1 whitespace-nowrap rounded-xl bg-blue-600 px-3 text-base font-semibold text-white shadow-lg active:bg-blue-700"
                >
                  {label}
                </button>
              ))}
              {/* Measuring only: once the unit is in the install phase its
                  state belongs to the install tiles. */}
              {unit.status === "active" && installOf(unit) === null && windows.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleUnitDone()}
                  className="min-h-14 shrink-0 rounded-xl bg-white px-4 text-base font-semibold text-emerald-800 shadow-lg ring-1 ring-emerald-600 active:bg-emerald-50 dark:bg-neutral-900 dark:text-emerald-300"
                >
                  ✓ Unit done
                </button>
              )}
            </div>
          </div>
        </BottomBar>
      )}
    </main>
  );
}

