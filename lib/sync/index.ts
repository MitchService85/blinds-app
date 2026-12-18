"use client";

import { notifyRemoteChange, onLocalWrite } from "../sync-events";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  createClient,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import type { Table } from "dexie";
import {
  clearCompanyId,
  db,
  persistCompanyId,
  primeCompanyId,
  type OutboxEntry,
  type OutboxTableName,
  adoptLegacyIssues,
} from "../db";
import { getCompanyIdSync } from "../tenant";
import { productionOrigin } from "../origin";
import type { SyncedRow } from "../types";

/**
 * Sync engine over lib/db.ts's outbox (see spec: Autosave and sync).
 *
 * Design:
 * - The UI never touches this module's internals directly except through
 *   `useSyncStatus()` and `forceSync()` (wired to "Save & exit").
 * - Every local write already lands in IndexedDB durably via lib/db.ts, so
 *   this module's only job is pushing the outbox to Supabase and pulling
 *   remote changes back in, without going through lib/db.ts's outbox-writing
 *   path (that would create sync loops).
 * - When NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY are not
 *   set (e.g. this build, or a dev machine with no Supabase project yet),
 *   `supabase` below is null and every exported function becomes a no-op.
 *   `useSyncStatus()` reports `state: "local-only"` in that case. This is
 *   the "wire-ready but inert without env vars" requirement.
 *
 * Conflict resolution (last-write-wins on `updated_at`):
 * Rather than a Postgres-side conditional upsert (RPC / trigger), this
 * pushes with a plain client-side LWW check: before upserting a batch, it
 * selects `id, updated_at` for those rows from Supabase and only includes
 * rows whose local `updated_at` is strictly newer than the server's (or
 * that don't exist server-side yet) in the upsert. Rows that lose the
 * comparison still have their outbox entries cleared — the authoritative
 * (newer) server copy will arrive on the next `pullSince()` instead. This
 * keeps the write path a single plain `upsert()` call (no stored
 * procedures to deploy/maintain) at the cost of one extra round-trip
 * `select` per batch, which is a non-issue at this app's scale (two users,
 * one job site at a time — see spec: "collisions are rare and low-stakes").
 */

// ---------------------------------------------------------------------------
// Client (guarded)
// ---------------------------------------------------------------------------

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const isBrowser = () => typeof window !== "undefined";

/** Tables live in the `blinds` schema (see createClient below). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BlindsClient = SupabaseClient<any, "public">;

const supabase: BlindsClient | null =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        // The app has its own project now (`measure`, ca-central-1) and owns
        // `public` there. It previously lived in a `blinds` schema inside the
        // HyperFocus project because the org was at its free-project cap; see
        // supabase/measure-migrations/001_init.sql.
        auth: {
          persistSession: isBrowser(),
          autoRefreshToken: isBrowser(),
          detectSessionInUrl: isBrowser(),
        },
      })
    : null;

/**
 * Which backend this build talks to. Sync watermarks are timestamps, and the
 * cutover copies `updated_at` verbatim, so a phone moving to the new project
 * would compare the new server's rows against a watermark it earned on the
 * old one and conclude it had already seen everything — pulling nothing and
 * showing an empty app that claimed to be synced.
 *
 * Stamping the backend into meta lets a switch be detected and the local
 * cache rebuilt from scratch exactly once.
 */
const BACKEND_KEY = "sync:backendRef";

function backendRef(): string {
  if (!SUPABASE_URL) return "";
  try {
    return new URL(SUPABASE_URL).host;
  } catch {
    return SUPABASE_URL;
  }
}

/**
 * If this device last synced against a different backend, drop every synced
 * table and all watermarks so the next pull rebuilds from the new server.
 *
 * The outbox is deliberately preserved: an edit made on the old backend that
 * never pushed is still the crew's work, and it carries its own row, so it
 * pushes to the new backend on the next drain (normalizeForPush stamps the
 * company). Losing it would be losing a measurement.
 */
async function resetIfBackendChanged(): Promise<void> {
  const current = backendRef();
  if (!current) return;
  const stored = (await db.meta.get(BACKEND_KEY))?.value as string | undefined;
  if (stored === current) return;

  if (stored) {
    for (const table of TABLES) {
      await getLocalTable(table).clear();
    }
    await Promise.all(
      TABLES.flatMap((t) => [db.meta.delete(`sync:watermark:${t}`), db.meta.delete(PULL_CURSOR_PREFIX + t)])
    );
    // The acting company came from the old backend's membership row.
    await clearCompanyId();
  }
  await db.meta.put({ key: BACKEND_KEY, value: current });
}

/** True when this build has Supabase env vars — i.e. sync can ever run. */
export function isSyncConfigured(): boolean {
  return supabase !== null;
}

// ---------------------------------------------------------------------------
// Local table access (raw Dexie writes, bypassing lib/db.ts's outbox path)
// ---------------------------------------------------------------------------

// FK order: a child table can only land once its parent exists server-side.
// This is the single source of truth — both push (drainOutbox) and pull
// (pullSince) walk it, so a new table can never be wired into one and
// forgotten in the other.
const TABLES: OutboxTableName[] = [
  "companies",
  "memberships",
  "projects",
  "invoices",
  "floors",
  "units",
  "windows",
  "photos",
  "exports",
  "project_shares",
  "deficiencies",
  "trips",
  "fix_batches",
  "fix_items",
];

function getLocalTable(table: OutboxTableName): Table<SyncedRow, string> {
  switch (table) {
    case "projects":
      return db.projects as unknown as Table<SyncedRow, string>;
    case "invoices":
      return db.invoices as unknown as Table<SyncedRow, string>;
    case "floors":
      return db.floors as unknown as Table<SyncedRow, string>;
    case "units":
      return db.units as unknown as Table<SyncedRow, string>;
    case "windows":
      return db.windows as unknown as Table<SyncedRow, string>;
    case "companies":
      return db.companies as unknown as Table<SyncedRow, string>;
    case "memberships":
      return db.memberships as unknown as Table<SyncedRow, string>;
    case "photos":
      return db.photos as unknown as Table<SyncedRow, string>;
    case "exports":
      return db.exports as unknown as Table<SyncedRow, string>;
    case "project_shares":
      return db.project_shares as unknown as Table<SyncedRow, string>;
    case "deficiencies":
      return db.deficiencies as unknown as Table<SyncedRow, string>;
    case "trips":
      return db.trips as unknown as Table<SyncedRow, string>;
    case "fix_batches":
      return db.fix_batches as unknown as Table<SyncedRow, string>;
    case "fix_items":
      return db.fix_items as unknown as Table<SyncedRow, string>;
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

let currentSession: Session | null = null;

async function getSession(): Promise<Session | null> {
  if (!supabase) return null;
  if (currentSession) return currentSession;
  const { data } = await supabase.auth.getSession();
  currentSession = data.session ?? null;
  return currentSession;
}

// ---------------------------------------------------------------------------
// Backoff
// ---------------------------------------------------------------------------

const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;

/**
 * Push and pull back off independently.
 *
 * They used to share one window, so that a flaky site connection could not
 * keep pulling while pushes were stalled — an older server copy landing over
 * a local edit that had not gone up yet. pullTable's own last-write-wins
 * guard covers that now (a newer local row is never overwritten), and the
 * shared window had a far worse failure of its own: drainOutbox schedules the
 * backoff, then runSyncOnce calls pullSince *in the same cycle*, which sees a
 * window that was set microseconds ago and returns having done nothing. One
 * permanently un-pushable row therefore stopped the device receiving anything
 * at all, which is exactly how Mike's phone stopped seeing the duplicated
 * floor while still reporting "Signed in".
 */
let backoffMs = 0;
let backoffUntil = 0;
let pullBackoffMs = 0;
let pullBackoffUntil = 0;

/**
 * Is this error one that waiting cannot fix?
 *
 * PostgREST passes the Postgres SQLSTATE through: 42xxx (insufficient
 * privilege, RLS, undefined column), 23xxx (constraint violations) and 22xxx
 * (bad data) all mean the request is wrong, not that the server is busy.
 * Backing off on those punishes every other table for something only a code
 * or data change will clear, so they keep the normal cadence and simply leave
 * their outbox entries queued.
 */
export function isPermanentError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(?:22|23|42|PGRST)/.test(code);
}

function scheduleBackoff(): void {
  // The triggering error isn't surfaced to the UI (see spec: sync failures
  // "never surface as blocking errors, only the pending count") — state
  // "error" plus the backoff window is all `useSyncStatus()` exposes.
  backoffMs = backoffMs ? Math.min(backoffMs * 2, MAX_BACKOFF_MS) : BASE_BACKOFF_MS;
  backoffUntil = Date.now() + backoffMs;
}

function resetBackoff(): void {
  backoffMs = 0;
  backoffUntil = 0;
}

function schedulePullBackoff(): void {
  pullBackoffMs = pullBackoffMs ? Math.min(pullBackoffMs * 2, MAX_BACKOFF_MS) : BASE_BACKOFF_MS;
  pullBackoffUntil = Date.now() + pullBackoffMs;
}

function resetPullBackoff(): void {
  pullBackoffMs = 0;
  pullBackoffUntil = 0;
}

// ---------------------------------------------------------------------------
// Push: drainOutbox
// ---------------------------------------------------------------------------

/**
 * Drain the local outbox to Supabase, oldest-first, batched per table.
 * No-op (resolves immediately) when sync isn't configured, when the last
 * attempt is still in its backoff window, or when there's no session yet
 * (RLS would reject anonymous writes anyway).
 */
export async function drainOutbox(): Promise<void> {
  const client = supabase;
  if (!client) return;
  if (Date.now() < backoffUntil) return;

  try {
    const session = await getSession();
    if (!session) return;

    const entries = await db.outbox.orderBy("at").toArray();
    if (entries.length === 0) {
      // Nothing queued means nothing left to have failed. Without this the
      // last error outlives the rows it was about, and refreshSnapshot (which
      // now reads lastSyncError, not just the backoff window) shows a device
      // that is fully caught up as permanently in error.
      lastSyncError = null;
      resetBackoff();
      return;
    }

    // Group outbox entries by table, then by rowId. Multiple edits to the
    // same row before a sync attempt collapse into one push of the row's
    // current state, but every contributing entry gets cleared together.
    const byTable = new Map<OutboxTableName, Map<string, number[]>>();
    for (const entry of entries) {
      if (entry.id === undefined) continue;
      let rowMap = byTable.get(entry.table);
      if (!rowMap) {
        rowMap = new Map();
        byTable.set(entry.table, rowMap);
      }
      const entryIds = rowMap.get(entry.rowId) ?? [];
      entryIds.push(entry.id);
      rowMap.set(entry.rowId, entryIds);
    }

    // Parent tables first so foreign keys always resolve; one table's
    // failure must not stop the others from draining.
    let firstError: unknown = null;
    for (const table of TABLES) {
      const rowMap = byTable.get(table);
      if (!rowMap) continue;
      try {
        for (const rowIdBatch of chunk([...rowMap.keys()], 100)) {
          await pushBatch(client, table, rowIdBatch, rowMap);
        }
      } catch (err) {
        if (firstError === null) firstError = err;
      }
    }

    if (firstError !== null) throw firstError;
    lastSyncError = null;
    resetBackoff();
  } catch (err) {
    const raw = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
    // The server's own words for "this device is not linked to your company"
    // are unactionable on a ladder. Say what it means and what fixes it.
    lastSyncError = /row-level security/i.test(raw)
      ? "This device isn't linked to your company yet, so uploads are being refused. Nothing is lost — reopen the app with signal, and if it persists, sign out and back in."
      : raw;
    // A rejected request is not a busy server: retrying it in five minutes
    // fails exactly as it does now, while every other table waits out the
    // window with it. Keep the cadence and let the offending rows sit.
    if (isPermanentError(err)) resetBackoff();
    else scheduleBackoff();
  }
}

/**
 * Fill fields that older local rows may lack (features shipped after the row
 * was written). PostgREST unions the keys of a bulk upsert and fills gaps
 * with NULL — which a NOT NULL column then rejects ("order_number ... 
 * violates not-null constraint" was blocking every floors push). Explicit
 * defaults make every row uniform and NULL-free.
 */
/** Exported for tests: this backfill is what rescues rows already queued by
 * a device that had no acting company when they were written. */
export function normalizeForPush(table: OutboxTableName, row: SyncedRow): SyncedRow {
  const r: Record<string, unknown> = { ...(row as unknown as Record<string, unknown>) };
  // The server stamps this itself on every write; a stale copy from the last
  // pull must not travel back up with the row.
  delete r.synced_at;
  // Backfill the acting company onto rows written before this device resolved
  // one (a build upgraded mid-session, or a row created while the membership
  // lookup was still in flight). The server rejects a write carrying another
  // company's id, so this can only ever supply the caller's own.
  if (table !== "companies" && !r.company_id) {
    const acting = getCompanyIdSync();
    if (acting) r.company_id = acting;
  }
  if (table === "projects") {
    r.pricing = r.pricing ?? null;
  } else if (table === "floors") {
    r.order_number = r.order_number ?? "";
    r.trips = r.trips ?? null;
  } else if (table === "units") {
    r.note = r.note ?? "";
    r.install = r.install ?? null;
    r.install_blocked = r.install_blocked ?? false;
    r.install_hold = r.install_hold ?? false;
    r.locked = r.locked ?? false;
    r.removed = r.removed ?? 0;
  } else if (table === "windows") {
    r.quantity = r.quantity ?? 1;
    r.note = r.note ?? "";
    r.longer_chain = r.longer_chain ?? false;
    r.mount_override = r.mount_override ?? null;
    r.panel_controls = r.panel_controls ?? null;
    r.checks_ack = r.checks_ack ?? false;
    r.tight_override = r.tight_override ?? null;
    r.measure_override = r.measure_override ?? null;
    r.chain_length = r.chain_length ?? null;
    r.motorized_override = r.motorized_override ?? null;
    r.issue_note = r.issue_note ?? "";
    r.issue_fault = r.issue_fault ?? null;
    r.issue_recut = r.issue_recut ?? false;
    r.issue_fixed_at = r.issue_fixed_at ?? null;
    r.issue_fix_note = r.issue_fix_note ?? "";
    r.portal_override = r.portal_override ?? null;
    r.height_right = r.height_right ?? null;
  } else if (table === "exports") {
    r.blind_count = r.blind_count ?? 0;
    r.filename = r.filename ?? "";
  } else if (table === "invoices") {
    r.number = r.number ?? "";
    r.issue_date = r.issue_date ?? "";
    r.due_date = r.due_date ?? "";
    r.status = r.status ?? "draft";
    r.lines = r.lines ?? [];
    r.hst_rate = r.hst_rate ?? 0;
    r.subtotal_cents = r.subtotal_cents ?? 0;
    r.hst_cents = r.hst_cents ?? 0;
    r.total_cents = r.total_cents ?? 0;
    r.issuer = r.issuer ?? {};
    r.sent_at = r.sent_at ?? null;
    r.paid_at = r.paid_at ?? null;
    r.bill_to = r.bill_to ?? "";
    r.po_number = r.po_number ?? "";
    r.terms = r.terms ?? "";
    r.note = r.note ?? "";
    r.payment_instructions = r.payment_instructions ?? "";
  } else if (table === "companies") {
    r.billing = r.billing ?? null;
  } else if (table === "project_shares") {
    r.label = r.label ?? "";
    r.revoked_at = r.revoked_at ?? null;
    r.last_used_at = r.last_used_at ?? null;
  } else if (table === "trips") {
    r.billable = r.billable ?? true;
    r.note = r.note ?? "";
    r.purpose = r.purpose ?? "other";
  } else if (table === "fix_batches") {
    r.name = r.name ?? "";
    r.floor_ids = r.floor_ids ?? [];
    r.rate_cents = r.rate_cents ?? null;
  } else if (table === "fix_items") {
    r.fault = r.fault ?? null;
    r.recut = r.recut ?? false;
    r.unit_was_blocked = r.unit_was_blocked ?? false;
    r.status = r.status ?? "open";
    r.fix_note = r.fix_note ?? "";
    r.qty = r.qty ?? 1;
    r.billable = r.billable ?? true;
    r.fixed_at = r.fixed_at ?? null;
    r.invoice_id = r.invoice_id ?? null;
    r.deficiency_id = r.deficiency_id ?? null;
  } else if (table === "deficiencies") {
    r.window_id = r.window_id ?? null;
    r.share_id = r.share_id ?? null;
    r.note = r.note ?? "";
    r.raised_by = r.raised_by ?? "";
    r.status = r.status ?? "open";
    r.resolved_at = r.resolved_at ?? null;
    r.fault = r.fault ?? null;
    r.recut = r.recut ?? false;
    r.fix_note = r.fix_note ?? "";
  }
  return r as unknown as SyncedRow;
}

/**
 * Tables a device may edit but never create a row in.
 *
 * `companies` is the tenant itself: the row exists before anyone signs in, and
 * `companies_insert` is `with check (is_platform_admin())`. Pushing it with
 * PostgREST's .upsert() sends INSERT ... ON CONFLICT DO UPDATE, and Postgres
 * checks that INSERT policy even on a statement that can only take the UPDATE
 * branch — so an ordinary device is refused every single time.
 */
export function pushIsUpdateOnly(table: OutboxTableName): boolean {
  return table === "companies";
}

async function pushBatch(
  client: BlindsClient,
  table: OutboxTableName,
  rowIds: string[],
  rowMap: Map<string, number[]>
): Promise<void> {
  const entryIdsToClear: number[] = [];
  for (const id of rowIds) entryIdsToClear.push(...(rowMap.get(id) ?? []));

  const localTable = getLocalTable(table);
  const localRows = await localTable.bulkGet(rowIds);
  const existing = localRows.filter((row): row is SyncedRow => row != null);

  if (existing.length === 0) {
    // Rows referenced by these outbox entries no longer exist locally
    // (shouldn't happen since deletes are soft, but stay defensive).
    await db.outbox.bulkDelete(entryIdsToClear);
    return;
  }

  const { data: serverRows, error: selectError } = await client
    .from(table)
    .select("id, updated_at")
    .in(
      "id",
      existing.map((row) => row.id)
    );
  if (selectError) throw selectError;

  const serverUpdatedAt = new Map<string, string>(
    ((serverRows ?? []) as Array<{ id: string; updated_at: string }>).map((row) => [
      row.id,
      row.updated_at,
    ])
  );

  // Last-write-wins: only push rows that are newer than (or absent from)
  // the server. ISO-8601 timestamps compare correctly as strings.
  const winners = existing.filter((row) => {
    const serverAt = serverUpdatedAt.get(row.id);
    return !serverAt || row.updated_at > serverAt;
  });

  if (winners.length > 0) {
    const payload = winners.map((row) => normalizeForPush(table, row));
    if (pushIsUpdateOnly(table)) {
      // A device can only ever EDIT its company; the row is created by the
      // platform when the tenant is set up. That distinction matters because
      // PostgREST compiles .upsert() to INSERT ... ON CONFLICT DO UPDATE, and
      // Postgres checks the INSERT policy on that statement even when the row
      // already exists and only the UPDATE branch will run. companies_insert
      // is `with check (is_platform_admin())`, so every ordinary device was
      // refused with "new row violates row-level security policy for table
      // companies" — forever, since no retry can make Mike a platform admin.
      // A plain .update() takes the companies_update path instead, and when
      // RLS does exclude the row it returns zero rows rather than an error, so
      // a non-admin's edit is dropped quietly instead of wedging the outbox.
      for (const row of payload) {
        const { id, ...fields } = row as unknown as Record<string, unknown> & { id: string };
        const { error: updateError } = await client.from(table).update(fields).eq("id", id);
        if (updateError) throw updateError;
      }
    } else {
      const { error: upsertError } = await client.from(table).upsert(payload, { onConflict: "id" });
      if (upsertError) throw upsertError;
    }
  }

  // Entries for rows that lost the LWW comparison are cleared too — the
  // newer server row will land locally via the next pullSince().
  await db.outbox.bulkDelete(entryIdsToClear);
}

// ---------------------------------------------------------------------------
// Pull: pullSince
// ---------------------------------------------------------------------------

const PULL_PAGE_SIZE = 500;

/**
 * Fetch rows updated since each table's last-synced watermark (stored in
 * the `meta` table) and write them straight into IndexedDB — via the raw
 * Dexie tables, not lib/db.ts's helpers, so this never re-enqueues outbox
 * entries for data that just came *from* the server.
 */
export async function pullSince(opts: { full?: boolean } = {}): Promise<string[]> {
  const client = supabase;
  if (!client) return [];
  // Pull's own window, not the push one — see the note above the backoff
  // state. Downloading is never what a failed upload is waiting on.
  if (Date.now() < pullBackoffUntil) return [];

  const changed: string[] = [];
  try {
    const session = await getSession();
    if (!session) return [];

    // Ask the server which tables have anything new before asking each one.
    // Most checks find nothing, and nothing used to cost fourteen requests.
    const only = opts.full ? null : await tablesWithNews(client);
    try {
      for (const table of TABLES) {
        if (only && !only.has(table)) continue;
        if (await pullTable(client, table)) changed.push(table);
      }
    } finally {
      // Even a pull that failed partway landed real rows for the tables
      // before the failure; the screens showing them should redraw.
      notifyRemoteChange(changed);
    }
    resetPullBackoff();
  } catch {
    schedulePullBackoff();
  }
  return changed;
}

/**
 * Which tables hold rows past this device's cursors — one request (the
 * sync_changed function, migration 016) instead of one per table. It applies
 * exactly the test pullTable does, under the same row-level security, so a
 * table it leaves out is one whose pull would have come back empty.
 *
 * Returns null — "ask every table, as before" — if the function is missing
 * (a server without 016), refuses, or cannot be reached, so the worst case is
 * the old behaviour, never a skipped table.
 */
async function tablesWithNews(client: BlindsClient): Promise<Set<OutboxTableName> | null> {
  try {
    const cursors: Record<string, PullCursor> = {};
    const stored = await db.meta.bulkGet(TABLES.map((t) => PULL_CURSOR_PREFIX + t));
    TABLES.forEach((t, i) => {
      cursors[t] = readCursor(stored[i]?.value);
    });
    const { data, error } = await client.rpc("sync_changed", { cursors });
    if (error || !Array.isArray(data)) return null;
    return new Set(data as OutboxTableName[]);
  } catch {
    return null;
  }
}

/**
 * Pull cursor: `at` plus the last row's `id`, so a page boundary landing in
 * the middle of rows that share one timestamp resumes exactly instead of
 * skipping the ties (a strict `gt` on the timestamp alone lost them).
 *
 * `at` is the server's synced_at, not the row's updated_at. Paging by the
 * device-stamped updated_at hid any row that reached the server late with
 * an old stamp — a phone whose cursor had passed that date was never told
 * (a three-week-old copy of a whole project surfaced only on a from-scratch
 * download, 2026-09-10). synced_at is stamped by the server on every write,
 * so nothing that lands after this device's last pull can be older than its
 * cursor. The key is versioned: the old updated_at-based cursor must not be
 * read as a synced_at one, and starting fresh is also what flushes anything
 * the old scheme already missed.
 */
const PULL_CURSOR_PREFIX = "sync:cursor:synced_at:";

interface PullCursor {
  at: string;
  id: string;
}

function readCursor(value: unknown): PullCursor {
  if (typeof value === "string") return { at: value, id: "" };
  const v = value as Partial<PullCursor> | undefined;
  return { at: v?.at ?? "1970-01-01T00:00:00.000Z", id: v?.id ?? "" };
}

/** Returns whether any row from another device was written locally. */
async function pullTable(client: BlindsClient, table: OutboxTableName): Promise<boolean> {
  let landed = false;
  const watermarkKey = PULL_CURSOR_PREFIX + table;
  const stored = await db.meta.get(watermarkKey);
  let cursor = readCursor(stored?.value);
  const localTable = getLocalTable(table);

  for (;;) {
    let query = client.from(table).select("*");
    query = cursor.id
      ? query.or(
          `synced_at.gt."${cursor.at}",and(synced_at.eq."${cursor.at}",id.gt."${cursor.id}")`
        )
      : query.gt("synced_at", cursor.at);
    const { data, error } = await query
      .order("synced_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(PULL_PAGE_SIZE);
    if (error) throw error;
    if (!data || data.length === 0) break;

    const rows = data as SyncedRow[];
    // Last-write-wins holds on the pull side too: a local row with a newer
    // updated_at (a pending edit whose push failed or hasn't run) must not
    // be overwritten by an older server copy — that both lost the edit and
    // then cleared its outbox entry as an LWW "loser" on the next drain.
    const locals = await localTable.bulkGet(rows.map((r) => r.id));
    const winners = rows.filter((row, i) => {
      const local = locals[i];
      return !local || row.updated_at > local.updated_at;
    });
    await db.transaction("rw", localTable, async () => {
      for (const row of winners) {
        await localTable.put(row);
      }
    });
    if (winners.length > 0) landed = true;

    const last = rows[rows.length - 1];
    // Every pulled row carries synced_at (the server stamps it); the fallback
    // only guards a server that has not run migration 007 yet.
    cursor = { at: last.synced_at ?? last.updated_at, id: last.id };
    await db.meta.put({ key: watermarkKey, value: cursor });

    if (rows.length < PULL_PAGE_SIZE) break;
  }
  return landed;
}

// ---------------------------------------------------------------------------
// Combined cycle
// ---------------------------------------------------------------------------

/**
 * One push+pull cycle at a time: start() wires syncOnce to an interval,
 * 'online', visibilitychange, and auth changes, and two interleaved cycles
 * can pull under a half-finished drain. A call landing mid-cycle joins the
 * running one instead of starting a second.
 */
/**
 * Wrap a cycle so only one runs at a time, and a call landing mid-cycle
 * books exactly one more run straight after.
 *
 * Joining the running cycle (what this used to do) is wrong for a sync: that
 * cycle may already be past its push, so whatever was written in the
 * meantime sat on the phone until the next round, or until the app was
 * reopened if the phone locked first. Notes ticked off in a fix batch took 2
 * to 13 minutes to reach the other phone (2026-10-19). The returned promise
 * settles once the booked run has finished too.
 */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  let again = false;
  return () => {
    if (inFlight) {
      again = true;
      return inFlight;
    }
    inFlight = (async () => {
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
}

/** Set by the manual "Sync now": the next cycle asks every table. */
let forceFullPull = false;

/** Push then pull once. Safe to call anytime; no-ops when unconfigured. */
export const syncOnce: () => Promise<void> = oneAtATime(() => runSyncOnce());

/**
 * Make sure this device knows which company it writes as, before anything is
 * pushed.
 *
 * resolveMembership() used to run in exactly one place — the moment someone
 * typed their sign-in code. A session outlives that by weeks (it refreshes
 * itself), so a device that reached the signed-in state WITHOUT passing
 * through that path had no acting company and no way to ever get one. Two
 * real routes there: signing in before the membership flow existed, and the
 * backend cutover, whose resetIfBackendChanged() deliberately clears the
 * company and left nothing to re-resolve it.
 *
 * The cost was total and silent: writeRow only stamps a company when it has
 * one, so every row was written without it, and every push was refused with
 * "new row violates row-level security policy" — 214 of Mike's changes queued
 * and rejected for nine days while the app reported "Signed in" (2026-09-09).
 *
 * Resolving here instead makes it self-healing: any device in that state
 * repairs itself on its next sync, and normalizeForPush then backfills the
 * company onto everything already waiting.
 */
async function ensureActingCompany(): Promise<void> {
  if (!supabase) return;
  if (getCompanyIdSync()) return;
  // Cached from a previous run — start()'s prime may not have landed yet.
  if (await primeCompanyId()) return;
  if (!(await getSession())) return; // signed out: nothing to resolve
  const { error } = await resolveMembership();
  if (error) lastSyncError = error;
}

/** When the last ask-every-table pull ran; 0 = not yet this session. */
let lastFullPullAt = 0;
/**
 * How often to ask every table regardless of what sync_changed says. Belt and
 * braces: the quick check is exact, but a device that somehow fell out of
 * step should not stay there until someone thinks to restart the app.
 */
const FULL_PULL_EVERY_MS = 5 * 60_000;

async function runSyncOnce(): Promise<void> {
  await ensureActingCompany();
  await drainOutbox();
  const full = forceFullPull || Date.now() - lastFullPullAt >= FULL_PULL_EVERY_MS;
  forceFullPull = false;
  const first = lastFullPullAt === 0;
  const changed = await pullSince({ full });
  if (full) lastFullPullAt = Date.now();
  // A phone on an older version may still flag a blind in the window's old
  // single-issue fields; move any that arrived into deficiency rows. Its
  // writes queue a push, which the local-write signal sends a moment later.
  // Only when windows actually came in (or once at start): the move reads
  // every window on the phone, which is not something to do every 15 seconds.
  if (first || changed.includes("windows")) await adoptLegacyIssues().catch(() => 0);
  // The seed-adoption pass is gone with lib/seed.ts: examples were real client
  // jobs seeded per device, which both leaked customer data to a signed-out
  // visitor and duplicated across phones. The sandbox that replaced it is
  // local-only and never syncs, so there is nothing to adopt.
  await refreshSnapshot();
}

/** Explicit "sync now" for UI actions like Save & exit (see spec). */
export const forceSync = syncOnce;

// ---------------------------------------------------------------------------
// Status store (subscribable snapshot for useSyncStatus)
// ---------------------------------------------------------------------------

export type SyncState = "local-only" | "synced" | "pending" | "offline" | "error";

interface StatusSnapshot {
  state: SyncState;
  pendingCount: number;
  signedIn: boolean;
  /** Which account this device is signed in as — the one thing you need to
   * know when a phone is syncing to the wrong place, and the answer to
   * "which of us is this?" without digging through the database. */
  email: string | null;
  /** Human-readable detail of the most recent sync failure, if any. */
  errorDetail: string | null;
}

let lastSyncError: string | null = null;

let cachedSnapshot: StatusSnapshot = {
  state: supabase ? "offline" : "local-only",
  pendingCount: 0,
  signedIn: false,
  email: null,
  errorDetail: null,
};

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribeStore(callback: () => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function getSnapshot(): StatusSnapshot {
  return cachedSnapshot;
}

/**
 * How many ROWS are waiting to upload.
 *
 * Every keystroke appends an outbox entry, and the push collapses them per
 * row before sending (drainOutbox groups by table then rowId). The count used
 * to be the raw entry total, so filling in the invoicing form once read as
 * "214 pending" — and for a day that number stood in for nine days of lost
 * measurements in two people's heads (2026-09-08). Distinct rows is what the
 * crew is actually asking about.
 */
export function distinctPendingRows(entries: Pick<OutboxEntry, "table" | "rowId">[]): number {
  const rows = new Set<string>();
  for (const e of entries) rows.add(`${e.table}:${e.rowId}`);
  return rows.size;
}

async function refreshSnapshot(): Promise<void> {
  if (!isBrowser()) return;

  // No compound (table, rowId) index on the outbox, and it holds hundreds of
  // entries at most, so read and reduce rather than index-scan.
  const pendingCount = distinctPendingRows(await db.outbox.toArray());
  const signedIn = currentSession != null;

  let state: SyncState;
  if (!supabase) {
    state = "local-only";
  } else if (!navigator.onLine) {
    state = "offline";
  } else if (lastSyncError !== null || Date.now() < backoffUntil) {
    // A permanent rejection deliberately leaves no backoff window (retrying
    // it sooner costs nothing and waiting fixes nothing), so the window alone
    // no longer tells the whole story — the unresolved error does.
    state = "error";
  } else if (pendingCount > 0) {
    state = "pending";
  } else {
    state = "synced";
  }

  cachedSnapshot = {
    state,
    pendingCount,
    signedIn,
    email: currentSession?.user?.email ?? null,
    errorDetail: lastSyncError,
  };
  notify();
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * Email a sign-in code (and link). The emailed 6-digit code is the primary
 * path: an iOS home-screen app has its own storage container, so a magic
 * link tapped in Mail opens Safari and signs in *there*, leaving the
 * installed app still signed out. Typing the code into the app itself
 * avoids that entirely — see verifyCode below.
 */
export async function signInWithEmail(email: string): Promise<{ error: string | null }> {
  if (!supabase) return { error: "Sync isn't configured on this build." };
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: true,
      // The production address, not the one this page is open at — a branch
      // alias or deploy URL is behind Vercel's sign-in wall (lib/origin.ts).
      emailRedirectTo: isBrowser() ? productionOrigin(window.location.origin) : undefined,
    },
  });
  if (!error) return { error: null };
  // Supabase's built-in sender is a testing service capped at a couple of
  // messages an hour; say so rather than surfacing "email rate limit
  // exceeded", which reads like a fault in the app.
  if (/rate limit/i.test(error.message)) {
    return {
      error:
        "Too many sign-in emails this hour (the built-in sender allows about two). Wait an hour, or add custom SMTP for unlimited sends.",
    };
  }
  return { error: error.message };
}

/**
 * Finish sign-in from the email — accepts either form:
 *
 *  - the 6-digit code (needs {{ .Token }} in the Magic Link email template);
 *  - the whole magic link, pasted. The link's `token` query param is the
 *    same one-time hash, and verifying it here is a direct API call, so it
 *    works even though the link's own redirect target isn't allowlisted
 *    (it lands on localhost) — and it signs in *this* app rather than
 *    whatever browser the link would have opened.
 */
export async function verifyCode(
  email: string,
  input: string
): Promise<{ error: string | null }> {
  if (!supabase) return { error: "Sync isn't configured on this build." };
  const raw = input.trim();
  if (!raw) return { error: "Paste the link or enter the code from your email." };

  const tokenHash = extractTokenHash(raw);
  const { error } = tokenHash
    ? await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        // A first-ever sign-in emails a "Confirm signup" link (type=signup);
        // later ones are type=magiclink. Trust the link's own type.
        type: extractOtpType(raw),
      })
    : await supabase.auth.verifyOtp({ email, token: raw, type: "email" });

  if (error) {
    const spent = /expired|invalid|not found/i.test(error.message);
    return {
      error: spent
        ? "That code has expired or was already used. Tap \u201cSend a new code\u201d."
        : error.message,
    };
  }
  const resolved = await resolveMembership();
  if (resolved.error) return resolved;
  void syncOnce();
  return { error: null };
}

/**
 * After sign-in, find which company this person belongs to and remember it.
 *
 * Runs BEFORE the first sync on purpose: every row this device writes is
 * stamped with the acting company, and the server rejects a write carrying
 * anyone else's id, so a device that synced before resolving would push rows
 * the server refuses. The invite is a promise; this first sign-in is the
 * acceptance.
 *
 * The whole thing is one accept_invite() call because a pending invitee can
 * see nothing to work with from here: memberships_read is scoped to
 * current_company_id(), which only counts an ACTIVE membership, so before
 * activation they cannot read even the invite addressed to them — and
 * memberships_write is admin-only, so they cannot activate it either. The
 * function is the one place that deadlock is broken, and it will only ever
 * touch a row whose email matches the caller's own verified token
 * (supabase/measure-migrations/003_accept_invite.sql).
 */
export async function resolveMembership(): Promise<{ error: string | null }> {
  if (!supabase) return { error: null };
  const session = await getSession();
  if (!session?.user.email) return { error: "Signed in, but no email on the session." };

  const { data, error } = await supabase.rpc("accept_invite");
  if (error) return { error: error.message };

  const companyId = data as string | null;
  if (!companyId) {
    // Signed in but belongs to nothing. Deliberately creates nothing: a
    // company exists only when Mitch sets it up (sales-led onboarding).
    await clearCompanyId();
    await supabase.auth.signOut();
    return {
      error:
        "That address isn't on a Measure team yet. Ask your company admin to invite you.",
    };
  }

  await persistCompanyId(companyId);
  return { error: null };
}

/** The link carries its own OTP type; fall back to a plain magic link. */
function extractOtpType(input: string): "magiclink" | "signup" | "invite" | "recovery" {
  try {
    const t = new URL(input).searchParams.get("type");
    if (t === "signup" || t === "invite" || t === "recovery") return t;
  } catch {
    // not a URL — fall through
  }
  return "magiclink";
}

/**
 * Pull the one-time token out of a pasted magic link. Returns null for a
 * plain numeric code, which goes down the email-OTP path instead.
 */
export function extractTokenHash(input: string): string | null {
  if (/^\d{4,8}$/.test(input)) return null;
  try {
    const url = new URL(input);
    const fromQuery = url.searchParams.get("token") ?? url.searchParams.get("token_hash");
    if (fromQuery) return fromQuery;
    // Some templates land the tokens in the fragment instead.
    const frag = new URLSearchParams(url.hash.replace(/^#/, ""));
    return frag.get("token_hash") ?? frag.get("token");
  } catch {
    // Not a URL — treat a long opaque string as a raw token hash.
    return input.length > 8 ? input : null;
  }
}

export async function signOutUser(): Promise<void> {
  // Clear the acting company even when sync is unconfigured: nothing may be
  // written under a company this device no longer belongs to.
  await clearCompanyId();
  if (!supabase) return;
  await supabase.auth.signOut();
}

// ---------------------------------------------------------------------------
// Loop: start()
// ---------------------------------------------------------------------------

/**
 * How often an open app checks for the rest of the crew's work. Each check
 * is one small request (sync_changed) that names the tables with news.
 * It was a minute, which with screens that never redrew meant two people on
 * the same floor could not see each other's ticks.
 */
const SYNC_INTERVAL_MS = 15_000;
/** Quiet time after the last local write before pushing it. */
const PUSH_DEBOUNCE_MS = 1_500;
const STATUS_POLL_MS = 3_000;

let started = false;

/**
 * Wire up the sync loop: run once immediately, then on 'online', on
 * visibilitychange, a moment after every local write, and every 15s while
 * the app is open. Also polls the
 * outbox count every few seconds so `pendingCount` stays live even though
 * lib/db.ts's writers (owned by other agents' code) can't call back into
 * this module directly. Idempotent — safe to call from every mounted
 * `useSyncStatus()` consumer.
 */
export function start(): void {
  if (started || !isBrowser()) return;
  started = true;

  // Detect a backend switch and rebuild the local cache if so, THEN prime the
  // acting company. Order matters: the reset clears the company, and priming
  // first would leave a stale id in memory pointing at the old backend.
  void resetIfBackendChanged().then(() => primeCompanyId());

  if (supabase) {
    supabase.auth.getSession().then(({ data }) => {
      currentSession = data.session ?? null;
      void refreshSnapshot();
    });

    supabase.auth.onAuthStateChange((_event, session) => {
      currentSession = session;
      void refreshSnapshot();
      if (session) void syncOnce();
    });

    window.addEventListener("online", () => {
      void refreshSnapshot();
      void syncOnce();
    });
    window.addEventListener("offline", () => {
      void refreshSnapshot();
    });
    // Visible again: catch up. Hidden (switched app, screen locked): send what
    // is waiting now, while the phone still lets the request out.
    document.addEventListener("visibilitychange", () => void syncOnce());

    let pushTimer: ReturnType<typeof setTimeout> | null = null;
    onLocalWrite(() => {
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        pushTimer = null;
        void syncOnce();
      }, PUSH_DEBOUNCE_MS);
    });

    // A backgrounded tab does not need polling; visibilitychange catches it up.
    setInterval(() => {
      if (document.visibilityState === "visible") void syncOnce();
    }, SYNC_INTERVAL_MS);
    void syncOnce();
  }

  setInterval(() => void refreshSnapshot(), STATUS_POLL_MS);
  void refreshSnapshot();
}

// ---------------------------------------------------------------------------
// React hook
// ---------------------------------------------------------------------------

export interface SyncStatus {
  state: SyncState;
  pendingCount: number;
  signedIn: boolean;
  /** The signed-in account's address, for "signed in as ...". */
  email: string | null;
  /** Detail of the most recent sync failure, if any. */
  errorDetail: string | null;
  /** Run a full push+pull immediately (the manual "Sync now" button). */
  syncNow: () => Promise<void>;
  /** Email a sign-in code. Returns an error message on failure, else null. */
  signIn: (email: string) => Promise<{ error: string | null }>;
  /** Finish sign-in with the 6-digit code from that email. */
  verify: (email: string, code: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

/**
 * Live sync status for the UI's status indicator (see spec: "always
 * visible ... never a spinner blocking entry") and the sign-in banner.
 * Starts the sync loop on first mount.
 */
export function useSyncStatus(): SyncStatus {
  // getServerSnapshot === getSnapshot: `cachedSnapshot` is a plain module
  // constant until start() runs (client-only), so the pre-hydration value
  // is stable and matches what the server would have rendered.
  const snapshot = useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);

  useEffect(() => {
    start();
  }, []);

  const signIn = useCallback((email: string) => signInWithEmail(email), []);
  const verify = useCallback(
    (email: string, code: string) => verifyCode(email, code),
    []
  );
  const signOut = useCallback(() => signOutUser(), []);

  const syncNow = useCallback(async () => {
    // Manual sync ignores both error backoffs — that's the point of the button.
    resetBackoff();
    resetPullBackoff();
    forceFullPull = true;
    await syncOnce();
  }, []);

  return {
    state: snapshot.state,
    pendingCount: snapshot.pendingCount,
    signedIn: snapshot.signedIn,
    email: snapshot.email,
    errorDetail: snapshot.errorDetail,
    syncNow,
    signIn,
    verify,
    signOut,
  };
}
