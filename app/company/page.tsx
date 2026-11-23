"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getCompany,
  inviteMember,
  listMembers,
  removeMember,
  setMemberRole,
  updateCompany,
} from "@/lib/db";
import { compressImage } from "@/lib/photos";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";
import { AccountCard } from "@/components/account-card";
import { emptyBilling } from "@/lib/invoice/draft";
import { parseDollarsToCents } from "@/lib/pricing";
import type { Company, CompanyBilling, Membership } from "@/lib/types";
import { BackHistoryButton } from "@/components/back-button";
import { BuildStamp } from "@/components/build-stamp";

/**
 * Company settings and the team roster.
 *
 * Branding here is stored for quoting to print later — a quote goes out under
 * the company's name, not the app's. Everything writes through lib/db.ts, so
 * edits are durable offline and sync like any other row; the server rejects
 * anything a non-admin tries, so this screen hides admin controls for
 * members rather than pretending they will work.
 */
export default function CompanyPage() {
  const [company, setCompany] = useState<Company | null>(null);
  // Billing is one jsonb value, so each edit rewrites the whole record. This
  // ref is what it merges into: reading React state instead would let two
  // edits landing in the same render both start from the pre-edit billing,
  // and the second would quietly revert the first.
  const latestBilling = useRef<CompanyBilling | null>(null);
  const [members, setMembers] = useState<Membership[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [myEmail, setMyEmail] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [c, m] = await Promise.all([getCompany(), listMembers()]);
    setCompany(c ?? null);
    setMembers(m);
    setLoading(false);
  }, []);

  useEffect(() => {
    // Load in an async callback rather than the effect body: setting state
    // synchronously inside an effect cascades renders (the same rule the
    // export-history hook follows).
    let cancelled = false;
    void (async () => {
      const [c, m] = await Promise.all([getCompany(), listMembers()]);
      if (cancelled) return;
      latestBilling.current = c?.billing ?? null;
      setCompany(c ?? null);
      setMembers(m);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Patch a branding field. State updates synchronously and the write follows:
   * awaiting the DB round-trip per keystroke made the caret lag and iOS
   * autocorrect lose the word it was fixing (field report, 2026-08-27).
   */
  function patch(next: Partial<Company>) {
    setCompany((c) => (c ? { ...c, ...next } : c));
    void updateCompany(next).then(() => {
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1200);
      triggerSyncIfAvailable();
    });
  }

  /** Patch one billing field. Billing is a single jsonb value, so a partial
   * edit has to be merged against the whole record, never written alone. */
  function patchBilling(next: Partial<CompanyBilling>) {
    const billing = { ...(latestBilling.current ?? emptyBilling()), ...next };
    latestBilling.current = billing;
    setCompany((c) => (c ? { ...c, billing } : c));
    void updateCompany({ billing }).then(() => {
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1200);
      triggerSyncIfAvailable();
    });
  }

  async function handleLogo(file: File) {
    // Same compression as unit photos: inline data URL, no blob storage to
    // fail in a dead zone.
    patch({ logo: await compressImage(file) });
  }

  async function handleInvite() {
    const email = inviteEmail.trim().toLowerCase();
    setInviteError(null);
    if (!email || !email.includes("@")) {
      setInviteError("Enter an email address.");
      return;
    }
    if (members.some((m) => m.email === email)) {
      setInviteError("That address is already on the team.");
      return;
    }
    await inviteMember(email);
    setInviteEmail("");
    await refresh();
    triggerSyncIfAvailable();
  }

  // Links arrive as /company#rates or #invoicing, but the sections only exist
  // once the company has loaded — after the browser has given up on the hash.
  useEffect(() => {
    if (loading) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [loading]);

  if (loading) {
    return <main className="p-4 text-sm text-neutral-500">Loading…</main>;
  }

  const me = myEmail ? members.find((m) => m.email === myEmail.toLowerCase()) : undefined;
  // Signed out is the sample company, where the team is there to try out.
  const canManage = me ? me.role === "admin" : myEmail === null;

  // No company row yet means signed out, or signed in but not yet synced —
  // which is exactly when someone comes to this screen looking for the
  // account controls. Show them here too rather than only alongside the
  // company settings they cannot see.
  if (!company) {
    return (
      <main className="flex flex-col gap-5 p-4">
        <header className="flex items-center gap-3">
          <BackHistoryButton label="Back" fallbackHref="/" />
          <h1 className="text-xl font-semibold">Settings</h1>
        </header>
        <p className="text-sm text-neutral-500">
          No company on this device yet. Sign in to sync and it will appear here.
        </p>
        <AccountCard />
        <BuildStamp />
      </main>
    );
  }

  return (
    <main className="flex flex-1 flex-col gap-5 p-4 pb-24">
      <header className="safe-sticky-top sticky z-20 -mx-4 flex items-center gap-3 bg-white/95 px-4 pb-3 backdrop-blur dark:bg-neutral-950/95">
        <BackHistoryButton label="Back" fallbackHref="/" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">Settings</h1>
          <div className="text-sm text-neutral-500">{company.name || "Your company"}</div>
        </div>
        {savedFlash && (
          <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400">✓ saved</span>
        )}
      </header>

      <RatesSection billing={company.billing ?? emptyBilling()} onChange={patchBilling} />
      <BillingSection billing={company.billing ?? emptyBilling()} onChange={patchBilling} />

      <h2 className="-mb-3 text-sm font-semibold text-neutral-500">Company</h2>
      <section className="flex flex-col gap-3">
        <div>
          <label className="mb-1 block text-sm text-neutral-500" htmlFor="company-name">
            Company name
          </label>
          <input
            id="company-name"
            type="text"
            value={company.name}
            onChange={(e) => patch({ name: e.target.value })}
            className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </div>

        <div>
          <div className="mb-1 text-sm text-neutral-500">
            Logo <span className="text-neutral-500">(printed on invoices)</span>
          </div>
          <div className="flex items-center gap-3">
            {company.logo ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={company.logo}
                  alt="Company logo"
                  className="h-16 w-16 rounded-lg border border-neutral-300 object-contain dark:border-neutral-700"
                />
                <button
                  type="button"
                  onClick={() => patch({ logo: "" })}
                  className="min-h-11 rounded-lg bg-neutral-100 px-4 text-sm font-medium dark:bg-neutral-800"
                >
                  Remove
                </button>
              </>
            ) : (
              <label className="flex h-16 w-16 cursor-pointer items-center justify-center rounded-lg border border-dashed border-neutral-300 text-2xl text-neutral-500 dark:border-neutral-700">
                +
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleLogo(f);
                  }}
                />
              </label>
            )}
          </div>
        </div>

      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-neutral-500">Team</h2>

        {members.map((m) => {
          const isMe = me?.id === m.id;
          return (
            <div
              key={m.id}
              className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium break-all">{m.email}</div>
                <div className="text-xs text-neutral-500">
                  {m.role === "admin" ? "Admin" : "Member"}
                  {isMe && " · you"}
                  {m.status === "invited" && " · invited, not signed in yet"}
                </div>
              </div>
              {/* Never on your own row: one slip there removes the only admin
                  or locks you out of this screen. */}
              {canManage && !isMe && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const toAdmin = m.role !== "admin";
                      if (
                        window.confirm(
                          toAdmin
                            ? `Make ${m.email} an admin? Admins can change rates, invoices and the team.`
                            : `Make ${m.email} a member? They keep measuring but can no longer change the team.`
                        )
                      ) {
                        void setMemberRole(m.id, toAdmin ? "admin" : "member").then(refresh);
                      }
                    }}
                    className="min-h-11 flex-1 rounded-lg bg-neutral-100 px-3 text-sm font-medium dark:bg-neutral-800"
                  >
                    {m.role === "admin" ? "Make member" : "Make admin"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remove ${m.email}? They lose access immediately, and their measurements stay with the company.`
                        )
                      ) {
                        void removeMember(m.id).then(refresh);
                      }
                    }}
                    className="min-h-11 flex-1 rounded-lg bg-red-50 px-3 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {canManage && (
        <div className="mt-1 flex flex-col gap-2 rounded-lg border border-dashed border-neutral-300 p-3 dark:border-neutral-700">
          <label className="text-xs text-neutral-500" htmlFor="invite-email">
            Invite someone by email. They join when they first sign in.
          </label>
          <div className="flex gap-2">
            <input
              id="invite-email"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              value={inviteEmail}
              onChange={(e) => {
                setInviteEmail(e.target.value);
                setInviteError(null);
              }}
              placeholder="name@company.com"
              className="min-h-11 flex-1 rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
            <button
              type="button"
              onClick={() => void handleInvite()}
              className="min-h-11 shrink-0 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white"
            >
              Invite
            </button>
          </div>
          {inviteError && <div className="text-xs text-red-600">{inviteError}</div>}
        </div>
        )}
      </section>

      <AccountCard onAccount={setMyEmail} />
      <BuildStamp />
    </main>
  );
}

/**
 * Billing identity — what gets printed on an invoice and copied onto it at
 * issue time. The HST number carries a warning because a Canadian invoice
 * over $30 without one cannot be claimed as an input tax credit, which is how
 * an invoice comes back from accounts payable instead of getting paid.
 */
function BillingSection({
  billing,
  onChange,
}: {
  billing: CompanyBilling;
  onChange: (next: Partial<CompanyBilling>) => void;
}) {
  // Mounted only once the company has loaded, so this runs in the browser.
  const [open, setOpen] = useState(() => window.location.hash === "#invoicing");
  const filled = Boolean(billing.hst_number.trim() && billing.address.trim());

  return (
    <section id="invoicing" className="flex scroll-mt-20 flex-col gap-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 items-center justify-between text-left"
      >
        <span className="text-sm font-semibold text-neutral-500">Invoicing details</span>
        <span className="flex items-center gap-2 text-xs text-neutral-500">
          {!filled && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
              incomplete
            </span>
          )}
          {open ? "Hide" : "Edit"}
        </span>
      </button>

      {open && (
        <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <BillingField
            label="Legal name"
            hint="Only if it differs from the company name above."
            value={billing.legal_name}
            onChange={(v) => onChange({ legal_name: v })}
          />
          <BillingField
            label="Address"
            value={billing.address}
            rows={3}
            onChange={(v) => onChange({ address: v })}
          />
          <BillingField
            label="Email"
            value={billing.email}
            type="email"
            onChange={(v) => onChange({ email: v })}
          />
          <BillingField
            label="Phone"
            value={billing.phone}
            type="tel"
            onChange={(v) => onChange({ phone: v })}
          />
          <BillingField
            label="HST / GST number"
            hint="Required on any invoice over $30 for the customer to claim the tax back."
            placeholder="12345 6789 RT0001"
            value={billing.hst_number}
            onChange={(v) => onChange({ hst_number: v })}
          />
          <BillingField
            label="Invoice prefix"
            hint={`Numbers run ${billing.invoice_prefix.trim() ? `${billing.invoice_prefix.trim()}-0001` : "0001"}, 0002, …`}
            placeholder="KIS"
            value={billing.invoice_prefix}
            onChange={(v) => onChange({ invoice_prefix: v })}
          />
          <BillingField
            label="Payment terms"
            hint="Sets the due date on a new invoice. “Net 30” means 30 days out."
            placeholder="Net 30"
            value={billing.payment_terms}
            onChange={(v) => onChange({ payment_terms: v })}
          />
          <BillingField
            label="How to pay"
            rows={3}
            placeholder="e-transfer to ap@example.com, or cheque payable to …"
            value={billing.payment_instructions}
            onChange={(v) => onChange({ payment_instructions: v })}
          />
          <BillingField
            label="Default bill to"
            hint="Prefilled on every new invoice — usually the office you send them all to."
            rows={3}
            value={billing.default_bill_to}
            onChange={(v) => onChange({ default_bill_to: v })}
          />
        </div>
      )}
    </section>
  );
}

function BillingField({
  label,
  hint,
  value,
  onChange,
  rows,
  placeholder,
  type = "text",
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
  type?: string;
}) {
  const className =
    "w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900";
  return (
    <label className="block">
      <span className="mb-1 block text-sm text-neutral-500">{label}</span>
      {rows ? (
        <textarea
          value={value}
          rows={rows}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={`${className} py-2`}
        />
      ) : (
        <input
          type={type}
          value={value}
          placeholder={placeholder}
          autoCapitalize={type === "email" ? "none" : undefined}
          autoCorrect={type === "email" ? "off" : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={`${className} min-h-11`}
        />
      )}
      {hint && <span className="mt-1 block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

/** What a blind, a removal, a motor and a trip are charged at — the numbers
 * every job's Money card is built from, so they sit at the top, open. */
function RatesSection({
  billing,
  onChange,
}: {
  billing: CompanyBilling;
  onChange: (next: Partial<CompanyBilling>) => void;
}) {
  return (
    <section id="rates" className="flex scroll-mt-20 flex-col gap-2">
      <h2 className="text-sm font-semibold text-neutral-500">Labour rates</h2>
      <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="mb-3 text-xs text-neutral-500">
          Charged on every job on top of the contract. Leave a rate blank when you don&apos;t bill
          that line.
        </div>
        <div className="grid grid-cols-2 gap-3">
          <RateField
            label="Install, per blind"
            cents={billing.install_per_blind_cents ?? null}
            onChange={(v) => onChange({ install_per_blind_cents: v })}
          />
          <RateField
            label="Removal, per old blind"
            cents={billing.removal_per_blind_cents ?? null}
            onChange={(v) => onChange({ removal_per_blind_cents: v })}
          />
          <RateField
            label="Motorized, per blind"
            cents={billing.motorized_premium_cents ?? null}
            onChange={(v) => onChange({ motorized_premium_cents: v })}
          />
          <RateField
            label="Trip charge, per trip"
            cents={billing.trip_charge_cents ?? null}
            onChange={(v) => onChange({ trip_charge_cents: v })}
          />
        </div>
      </div>
    </section>
  );
}

/** A dollar amount held as text while typing, stored as integer cents. */
function RateField({
  label,
  cents,
  onChange,
}: {
  label: string;
  cents: number | null;
  onChange: (cents: number | null) => void;
}) {
  const [text, setText] = useState(cents === null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, ""));
  const invalid = text.trim() !== "" && parseDollarsToCents(text) === null;
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-neutral-500">{label}</span>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-neutral-500">
          $
        </span>
        <input
          value={text}
          inputMode="decimal"
          placeholder="not billed"
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value.trim() === "") onChange(null);
            else {
              const parsed = parseDollarsToCents(e.target.value);
              if (parsed !== null) onChange(parsed);
            }
          }}
          className={`min-h-11 w-full rounded-lg border px-3 pl-7 text-sm dark:bg-neutral-900 ${
            invalid ? "border-red-400 dark:border-red-600" : "border-neutral-300 dark:border-neutral-700"
          }`}
        />
      </div>
      {invalid && (
        <span className="mt-1 block text-xs text-red-600 dark:text-red-400">
          Not an amount — not saved
        </span>
      )}
    </label>
  );
}
