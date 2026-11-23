"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createInvoice,
  db,
  getCompany,
  listAllInvoices,
  listFloors,
  updateProject,
  listTrips,
} from "@/lib/db";
import {
  computeInvoice,
  countActualBlinds,
  countRemoved,
  effectivePricing,
  emptyPricing,
  formatCents,
  parseDollarsToCents,
  type Invoice,
  type MoneyFloor,
} from "@/lib/pricing";
import { TRIP_PURPOSE_LABEL } from "@/components/trip-log";
import type { Company, InvoiceRecord, InvoiceStatus, Project, ProjectPricing, Trip } from "@/lib/types";
import { deliverFile } from "@/lib/export/deliver";
import { buildDraft, formatInvoiceDate, linesFromComputed } from "@/lib/invoice/draft";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";

/** A floor's money slice plus what the invoice workbook's appendix needs. */
interface FloorMoney {
  label: string;
  order_number: string;
  money: MoneyFloor;
}

interface MoneyCardProps {
  project: Project;
  /** Bumped by the trip log when a trip is added, billed/unbilled or removed,
   * so the money here re-reads. The two cards sit on one screen; an invoice
   * that still showed four trips after a fifth was logged would be read as
   * the app losing it. */
  tripsVersion?: number;
  /** Parent's copy of the project must follow a pricing save. */
  onProjectChange: (project: Project) => void;
}

/**
 * The project screen's Money card (see
 * docs/superpowers/plans/2026-08-21-job-money-plan.md): Danny's locked
 * contract, the crew's billable extras computed from live counts, HST, and
 * the actual-vs-quoted variance badge. Invisible until pricing is set up —
 * a project with no money recorded shows only the "Set up pricing" affordance.
 */
/** Pure data load (no state writes) — same split as the project page's
 * loadProjectData, and bulk reads like the dashboard: three queries total,
 * however many floors and units the project has. */
async function loadFloorMoney(projectId: string): Promise<FloorMoney[]> {
  const floorRows = await listFloors(projectId);
  const units = await db.units
    .where("floor_id")
    .anyOf(floorRows.map((f) => f.id))
    .filter((u) => !u.deleted)
    .toArray();
  const windows = await db.windows
    .where("unit_id")
    .anyOf(units.map((u) => u.id))
    .filter((w) => !w.deleted)
    .toArray();

  const windowsByUnit = new Map<string, typeof windows>();
  for (const w of windows) {
    const list = windowsByUnit.get(w.unit_id) ?? [];
    list.push(w);
    windowsByUnit.set(w.unit_id, list);
  }
  return floorRows.map((f) => ({
    label: f.label,
    order_number: f.order_number ?? "",
    money: {
      defaults: f.defaults,
      units: units
        .filter((u) => u.floor_id === f.id)
        .map((u) => ({
          status: u.status,
          removed: u.removed ?? 0,
          windows: (windowsByUnit.get(u.id) ?? []).map((w) => ({
            widths: w.widths,
            quantity: w.quantity,
            motorized_override: w.motorized_override,
          })),
        })),
    },
  }));
}

export function MoneyCard({ project, onProjectChange, tripsVersion = 0 }: MoneyCardProps) {
  const router = useRouter();
  const [floors, setFloors] = useState<FloorMoney[] | null>(null);
  // Trips are the project's, not the floors' — see lib/types.ts Trip.
  const [tripLog, setTripLog] = useState<Trip[]>([]);
  const [editing, setEditing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [creating, setCreating] = useState(false);
  const [company, setCompany] = useState<Company | null>(null);

  useEffect(() => {
    (async () => {
      const [f, t] = await Promise.all([loadFloorMoney(project.id), listTrips(project.id)]);
      setFloors(f);
      setTripLog(t);
    })();
  }, [project.id, tripsVersion]);

  useEffect(() => {
    // The whole company's invoices, not just this project's: the number
    // series is company-wide, so a new draft here has to see them all.
    let cancelled = false;
    void (async () => {
      const [all, c] = await Promise.all([listAllInvoices(), getCompany()]);
      if (cancelled) return;
      setInvoices(all);
      setCompany(c ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(pricing: ProjectPricing) {
    const updated = await updateProject(project.id, { pricing });
    onProjectChange(updated);
    setEditing(false);
  }

  const stored = project.pricing ?? null;
  // Contract and quoted count from the job; rates from Settings.
  const pricing = stored ? effectivePricing(stored, company?.billing) : null;
  const invoice =
    pricing && floors ? computeInvoice(pricing, floors.map((f) => f.money), tripLog) : null;
  const ratesSet = Boolean(
    company?.billing &&
      (company.billing.install_per_blind_cents != null ||
        company.billing.removal_per_blind_cents != null ||
        company.billing.motorized_premium_cents != null ||
        company.billing.trip_charge_cents != null)
  );

  // Trips ticked billable that the bill leaves out because no rate is set.
  const billableTrips = tripLog.filter((t) => t.billable).length;
  const tripRateMissing = billableTrips > 0 && pricing?.trip_charge_cents == null;

  async function handleInvoiceExport() {
    if (!pricing || !floors || !invoice || exporting) return;
    setExporting(true);
    try {
      const mod = await import("@/lib/export/invoice").catch(() => null);
      if (!mod) return;
      const input = {
        project_name: project.name,
        address: project.address,
        export_date: new Date().toISOString().slice(0, 10),
        order_numbers: floors.map((f) => f.order_number).filter(Boolean),
        invoice,
        note: pricing.note,
        floors: floors.map((f) => ({
          label: f.label,
          blinds: countActualBlinds([f.money]),
          removed: countRemoved([f.money]),
        })),
        trips: tripLog.map((t) => ({
          date: t.date,
          purpose: TRIP_PURPOSE_LABEL[t.purpose],
          billable: t.billable,
          note: t.note,
        })),
      };
      const blob = await mod.exportInvoiceToBlob(input);
      await deliverFile(blob, mod.suggestedInvoiceFilename(input));
    } finally {
      setExporting(false);
    }
  }

  /** Seed a draft from what the card is already showing, then open it. The
   * lines arrive as ordinary editable rows — the job model gets it close, Mike
   * decides what actually goes on the invoice. */
  async function handleNewInvoice() {
    if (!invoice || !floors || creating) return;
    // A new draft always starts from the whole job. On a job that has been
    // invoiced already that is a second bill for the same work unless the
    // lines are trimmed, so say so before making it.
    const earlier = invoices.filter((i) => i.project_id === project.id);
    if (
      earlier.length > 0 &&
      !confirm(
        `This job already has ${earlier.length === 1 ? "an invoice" : `${earlier.length} invoices`} (${earlier
          .map((i) => i.number || "untitled")
          .join(", ")}).\n\nA new one starts with every line for the whole job again. Take off anything already billed before you send it.\n\nMake a new invoice?`
      )
    )
      return;
    setCreating(true);
    try {
      const draft = buildDraft({
        projectId: project.id,
        lines: linesFromComputed(invoice),
        company: company ?? { name: "", logo: "", billing: null },
        // Only this project's own company counts toward the series — the
        // sandbox's invoices sit in the same local table and must not bump a
        // real company's numbering (or be bumped by it).
        existingNumbers: sameCompany(invoices, project).map((i) => i.number),
        poNumber: floors.map((f) => f.order_number).find(Boolean) ?? "",
      });
      const created = await createInvoice(draft);
      triggerSyncIfAvailable();
      router.push(`/project/${project.id}/invoice/${created.id}`);
    } finally {
      setCreating(false);
    }
  }

  const projectInvoices = invoices.filter((i) => i.project_id === project.id);

  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-500">Money</h2>
        {stored && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="-my-2.5 -mr-2 flex min-h-11 items-center px-3 text-sm text-blue-600"
          >
            Edit
          </button>
        )}
      </div>

      {/* The editor replaces whatever it is editing — the button or the
          summary — rather than appearing further down the page under the
          Invoices block, where a tap on "Set contract" looked like it did
          nothing until you scrolled (2026-09-15 UI check). */}
      {editing ? (
        <PricingSheet
          initial={stored ?? emptyPricing()}
          onSave={handleSave}
          onClose={() => setEditing(false)}
        />
      ) : !stored ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="min-h-11 w-full rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
        >
          + Set contract
        </button>
      ) : (
        pricing &&
        invoice && (
          <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
            <InvoiceLines invoice={invoice} />
            <VarianceBadge invoice={invoice} />
            {pricing.note && (
              <div className="mt-2 text-xs text-neutral-500">{pricing.note}</div>
            )}
            {!ratesSet && (
              <div className="mt-2 text-xs text-neutral-500">
                No labour rates set yet.{" "}
                <Link href="/company#rates" className="text-blue-600 underline">
                  Add them in Settings
                </Link>{" "}
                to bill install, removal, motorized and trips.
              </div>
            )}
            {ratesSet && tripRateMissing && (
              <div className="mt-2 text-xs text-neutral-500">
                {billableTrips} billable {billableTrips === 1 ? "trip is" : "trips are"} not on this
                bill: there is no trip rate.{" "}
                <Link href="/company#rates" className="text-blue-600 underline">
                  Set one in Settings
                </Link>
                .
              </div>
            )}
            {invoice.lines.length > 0 && (
              <button
                type="button"
                onClick={() => void handleInvoiceExport()}
                disabled={exporting}
                className="mt-3 min-h-11 w-full rounded-lg bg-neutral-100 text-sm font-medium active:bg-neutral-200 disabled:opacity-60 dark:bg-neutral-800 dark:active:bg-neutral-700"
              >
                {exporting ? "Exporting…" : "Job cost summary (.xlsx)"}
              </button>
            )}
          </div>
        )
      )}

      <div className="mt-4">
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="text-sm font-semibold text-neutral-500">Invoices</h3>
          {projectInvoices.length > 0 && (
            <span className="text-xs text-neutral-500">
              {formatCents(
                projectInvoices
                  .filter((i) => i.status !== "draft")
                  .reduce((sum, i) => sum + i.total_cents, 0)
              )}{" "}
              issued
            </span>
          )}
        </div>
        <div className="flex flex-col gap-2">
          {projectInvoices.map((inv) => (
            <Link
              key={inv.id}
              href={`/project/${project.id}/invoice/${inv.id}`}
              className="flex min-h-14 items-center justify-between gap-2 rounded-xl border border-neutral-200 p-3 active:bg-neutral-50 dark:border-neutral-800 dark:active:bg-neutral-900"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{inv.number || "Untitled"}</span>
                <span className="block text-xs text-neutral-500">
                  {formatInvoiceDate(inv.issue_date)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums text-sm">{formatCents(inv.total_cents)}</span>
                <StatusPill status={inv.status} />
              </span>
            </Link>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void handleNewInvoice()}
          disabled={!invoice || creating}
          className="mt-2 min-h-11 w-full rounded-lg bg-blue-600 text-sm font-semibold text-white active:bg-blue-700 disabled:bg-neutral-100 disabled:font-medium disabled:text-neutral-400 dark:disabled:bg-neutral-800"
        >
          {creating ? "Creating…" : "+ New invoice"}
        </button>
        {!invoice && (
          <div className="mt-1 text-xs text-neutral-500">
            Set the contract first — an invoice starts from these lines.
          </div>
        )}
      </div>

    </section>
  );
}

/** Rows that share a tenant with `owner`. An unstamped row on either side is
 * included: it was written before this device resolved a membership and will
 * be backfilled with this same company on push. */
function sameCompany<T extends { company_id?: string }>(
  rows: T[],
  owner: { company_id?: string }
): T[] {
  return rows.filter((r) => !owner.company_id || !r.company_id || r.company_id === owner.company_id);
}

const STATUS_STYLE: Record<InvoiceStatus, string> = {
  draft: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300",
  sent: "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200",
  paid: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200",
};

function StatusPill({ status }: { status: InvoiceStatus }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status]}`}>
      {status}
    </span>
  );
}

function InvoiceLines({ invoice }: { invoice: Invoice }) {
  return (
    <>
      {invoice.lines.length === 0 && (
        <div className="text-sm text-neutral-500">Nothing billable yet.</div>
      )}
      <dl className="flex flex-col gap-1 text-sm">
        {invoice.lines.map((line) => (
          <div key={line.key} className="flex items-baseline justify-between gap-2">
            <dt className="text-neutral-600 dark:text-neutral-300">
              {line.label}
              {line.qty !== null && line.unit_cents !== null && (
                <span className="text-neutral-500">
                  {" "}
                  ({line.qty} × {formatCents(line.unit_cents)})
                </span>
              )}
            </dt>
            <dd className="tabular-nums">{formatCents(line.amount_cents)}</dd>
          </div>
        ))}
        {invoice.lines.length > 0 && (
          <>
            <div className="mt-1 flex items-baseline justify-between border-t border-neutral-200 pt-1 dark:border-neutral-800">
              <dt className="text-neutral-600 dark:text-neutral-300">Subtotal</dt>
              <dd className="tabular-nums">{formatCents(invoice.subtotal_cents)}</dd>
            </div>
            <div className="flex items-baseline justify-between">
              <dt className="text-neutral-600 dark:text-neutral-300">HST 13%</dt>
              <dd className="tabular-nums">{formatCents(invoice.hst_cents)}</dd>
            </div>
            <div className="flex items-baseline justify-between text-base font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">{formatCents(invoice.total_cents)}</dd>
            </div>
          </>
        )}
      </dl>
    </>
  );
}

/**
 * Actual blinds vs Danny's plan-takeoff count. Over-quote gets the amber
 * warning treatment (same idea as the measurement checks: flag it before it
 * costs us) — that's the change-order conversation, to be had before install.
 */
function VarianceBadge({ invoice }: { invoice: Invoice }) {
  const base = "mt-3 inline-block rounded-full px-2.5 py-1 text-xs font-medium";
  if (invoice.variance === null) {
    return (
      <div className={`${base} bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300`}>
        {invoice.actual_blinds} blind{invoice.actual_blinds === 1 ? "" : "s"} measured
      </div>
    );
  }
  if (invoice.variance > 0) {
    return (
      <div className={`${base} bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200`}>
        <Icon name="alert" size={14} /> {invoice.actual_blinds} measured — {invoice.variance} over quote
      </div>
    );
  }
  if (invoice.variance < 0) {
    return (
      <div className={`${base} bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300`}>
        {invoice.actual_blinds} measured — {-invoice.variance} under quote
      </div>
    );
  }
  return (
    <div className={`${base} bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200`}>
      <Icon name="check" size={14} /> {invoice.actual_blinds} measured — matches quote
    </div>
  );
}

// ---------------------------------------------------------------------------
// Editor sheet
// ---------------------------------------------------------------------------

const centsToInput = (cents: number | null): string =>
  cents === null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, "");

interface PricingSheetProps {
  initial: ProjectPricing;
  onSave: (pricing: ProjectPricing) => Promise<void>;
  onClose: () => void;
}

function PricingSheet({ initial, onSave, onClose }: PricingSheetProps) {
  // Dollar fields live as strings while editing; blank = not set.
  const [contract, setContract] = useState(centsToInput(initial.contract_cents));
  const [quoted, setQuoted] = useState(
    initial.quoted_blind_count === null ? "" : String(initial.quoted_blind_count)
  );
  const [note, setNote] = useState(initial.note);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    try {
      const quotedCount = /^\d+$/.test(quoted.trim()) ? parseInt(quoted.trim(), 10) : null;
      // Rates are company-wide now (Settings); the legacy per-project fields
      // are carried through untouched so old rows keep parsing.
      await onSave({
        ...initial,
        contract_cents: parseDollarsToCents(contract),
        quoted_blind_count: quotedCount,
        note,
      });
    } finally {
      setSaving(false);
    }
  }

  // In the page, not a fixed overlay (components/keyboard.tsx).
  return (
    <div className="rounded-xl border border-blue-300 bg-blue-50/40 p-4 dark:border-blue-800 dark:bg-blue-950/20">
      <div className="mb-3 text-sm font-semibold">Job contract</div>
      <div className="flex flex-col gap-3">
        <DollarField label="Contract price" value={contract} onChange={setContract} />
        <label>
          <span className="mb-1 block text-sm text-neutral-500">
            Quoted blind count (from the plan takeoff)
          </span>
          <input
            value={quoted}
            onChange={(e) => setQuoted(e.target.value)}
            inputMode="numeric"
            placeholder="e.g. 96"
            className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
        <label>
          <span className="mb-1 block text-sm text-neutral-500">Note</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. install billed separately, net 30"
            rows={2}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
        <div className="text-xs text-neutral-500">
          Labour rates (install, removal, motorized, trips) are set once for the whole company in{" "}
          <Link href="/company#rates" className="underline">
            Settings
          </Link>
          .
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 flex-1 rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-semibold text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

function DollarField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const invalid = value.trim() !== "" && parseDollarsToCents(value) === null;
  return (
    <label>
      <span className="mb-1 block text-sm text-neutral-500">{label}</span>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-neutral-500">
          $
        </span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode="decimal"
          placeholder="not billed"
          className={`min-h-11 w-full rounded-lg border px-3 pl-7 text-sm dark:bg-neutral-900 ${
            invalid
              ? "border-red-400 dark:border-red-600"
              : "border-neutral-300 dark:border-neutral-700"
          }`}
        />
      </div>
    </label>
  );
}
