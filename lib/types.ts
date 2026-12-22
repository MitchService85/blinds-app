// Data model per docs/superpowers/specs/2026-08-12-measure-app-design.md
// All rows carry id (uuid), updated_at (ISO string), deleted (bool) for sync.

export interface SyncedRow {
  id: string;
  /** Stamped by the device that wrote the row; decides last-write-wins. */
  updated_at: string;
  /** Stamped by the server on every write; what the pull pages by. Absent on
   * a row this device wrote and has not yet seen come back. */
  synced_at?: string;
  deleted: boolean;
}

/**
 * A row owned by exactly one company. Optional because it is stamped by
 * lib/db.ts's write funnel rather than by callers, and because rows written
 * before a device resolved its membership are backfilled on push.
 *
 * `companies` deliberately does NOT extend this: it is the tenant itself and
 * is keyed by `id`.
 */
export interface TenantRow extends SyncedRow {
  company_id?: string;
}

export type BuildingType = "residential" | "commercial";

/**
 * Job money for a project (see docs/superpowers/plans/2026-08-21-job-money-plan.md).
 *
 * The contract is priced off plan takeoffs and locked BEFORE the crew
 * measures, so there is no quote generation here: contract_cents is a recorded
 * fact and quoted_blind_count is the takeoff to compare actuals against. All
 * money is integer cents (same no-floats rule as integer sixteenths).
 *
 * The per-blind rates below are LEGACY as of 2026-09-06: rates are company
 * defaults in CompanyBilling now, and the Money card reads those. The fields
 * stay so rows written before the move still parse; the UI no longer edits
 * them.
 */
export interface ProjectPricing {
  /** Danny's locked contract price. */
  contract_cents: number | null;
  /** Danny's blind count from the plan takeoff, for variance vs actuals. */
  quoted_blind_count: number | null;
  removal_per_blind_cents: number | null;
  install_per_blind_cents: number | null;
  /** Upcharge per motorized blind (floor default + per-window override). */
  motorized_premium_cents: number | null;
  /** Charge per recorded site trip (floors.trips). */
  trip_charge_cents: number | null;
  note: string;
}

export interface Project extends TenantRow {
  name: string;
  address: string;
  building_type: BuildingType;
  /** Room-tag chip set for this project, e.g. ["LR", "BR", "MBR", "Kit", ...] */
  tag_chips: string[];
  /** Job money. Absent/null = feature not set up for this project. */
  pricing?: ProjectPricing | null;
}

/**
 * Where the blind sits relative to the opening. null = don't note anything
 * (matches jobs like Alcon that never say).
 *
 * Deliberately independent of `tight`: mount is *where it sits*, tight is
 * *how it was measured*, and a window can be both (inside mount, measured
 * tight). They were one 4-way control until 2026-08-18 and no file in the
 * corpus ever combined them, but that was the control's limitation, not a
 * real constraint.
 */
export type MountType = null | "inside" | "outside";

/**
 * Values that may still be sitting in stored rows. "inside_tight" predates
 * the mount/tight split and meant only "TIGHT MEASURES" — it never implied an
 * inside mount — so readers normalise it to { mount: null, tight: true }.
 */
export type StoredMountType = MountType | "inside_tight";

/**
 * How the opening was measured — the factory's two conventions (Annie at
 * Elite, 2026-08-26): "tight" = measured tight to the opening, the factory
 * takes its deduction; "finished" = the number already IS the finished blind
 * size. null = don't note anything. Exports as "TIGHT MEASURES" /
 * "FINISHED MEASURES" leading the Notes column.
 */
export type MeasureType = null | "tight" | "finished";

/** The floor settings a drape has. Roll, drive, chain, deduct are blinds only. */
export interface DraperySettings {
  measure: MeasureType;
  mount: MountType;
  motorized: boolean;
  extra_note: string;
}

export interface FloorDefaults {
  /** Reverse roll -> exports as "Rev" */
  roll: boolean;
  /** Default drive/control side */
  drive: "L" | "R";
  /**
   * Legacy boolean from before "finished" existed (2026-08-26), kept because
   * a phone on an older bundle only reads this. Writers keep it in sync
   * (`tight === (measure === "tight")`); readers prefer `measure` and fall
   * back here for rows written before it. Independent of `mount` since
   * 2026-08-18.
   */
  tight: boolean;
  /** How the floor was measured. Absent on rows older than 2026-08-26. */
  measure?: MeasureType;
  /** Where the blind sits, noted on every exported row. Absent on old rows. */
  mount?: StoredMountType;
  /**
   * Whole floor is motorized. The corpus records this per room/zone rather
   * than per window (Canadian Tire marks "Motorized" on a zone header covering
   * every size beneath it), so it lives here with a per-window override.
   */
  motorized?: boolean;
  /**
   * Chain type for the job, e.g. "Metal" (2000-181 University). Reaches the
   * factory through the Notes column: the template's Chain column is reserved
   * for a length per its Instructions sheet, so a type cannot go there.
   */
  chain_type?: string;
  /** Extra note applied to every window on this floor, e.g. "DRILL HOLES IN FASCIA" */
  extra_note: string;
  /** Elite portal choices. Absent = never set up; the Portal sheet fills in defaults. */
  portal?: Partial<PortalSpec>;
  /**
   * Blinds AND drapes on this floor. Each window then says which it is
   * (portal_override.product), and drapes take `drapery` below instead of the
   * blinds' settings. See lib/covering.ts.
   */
  mixed?: boolean;
  drapery?: DraperySettings;
  /** D value shown in export header, e.g. "1/2" */
  d_value: string;
  /** Fabric color codes for the header block */
  /**
   * Fabric code per room type, written into the export header block so the
   * factory knows which fabric each tagged row takes. Keyed to Mike's own
   * designations (MBR/LR/BR/K), which the factory has always processed and
   * returns labelled the same way.
   *
   * Master bedroom is its own slot as of 2026-08-20: BR and MBR both fell
   * under a single "Bed" code before, so a master bedroom could not be given
   * a different fabric. The old "Studio" slot went at the same time — nothing
   * in any job is tagged Studio.
   */
  color_codes: {
    mbed: string;
    liv: string;
    bed: string;
    kit: string;
    /**
     * Studio/bachelor. Its own fabric because the whole place doubles as the
     * bedroom, so it usually wants blackout even though no room is tagged as
     * a bedroom.
     */
    stu: string;
  };
}

/**
 * What Elite's e-PIC One portal needs beyond the measurements, set once per
 * floor (Ken O'Con, 2026-12: every one of these came off a phone call because
 * the app had nowhere to keep them). Strings are the portal's own dropdown
 * text, from lib/portal-options.ts. See
 * docs/superpowers/specs/2026-12-18-epic-portal-field-map.md.
 */
export interface PortalSpec {
  product: "roller" | "drapery";
  /** Portal fabric name per room tag (tag_base), e.g. { Den: "ProWeave S BO Alabaster" }. */
  fabrics: Record<string, string>;
  // Roller shades (cassette)
  cassette: string;
  cassette_colour: string;
  bottom_rail: string;
  /** Control type for blinds that are not motorized, e.g. CHAINGUARD. */
  manual_control: string;
  chain_type: string;
  motor: string;
  /** One remote per room, sized to how many motorized blinds it covers. */
  remotes: boolean;
  /** Chargers for the job; they ride on the first motorized blinds. */
  chargers: number;
  // Drapery
  lining: string;
  header_style: string;
  fullness: string;
  stacking: string;
  returns: string;
  track: string;
  brackets: string;
  carrier: string;
  master_carrier: string;
  control_rod: string;
  drapery_motor: string;
}

/** The few portal choices that vary by window (K2 took a smaller motor). */
export interface PortalOverride {
  product?: PortalSpec["product"];
  fabric?: string;
  motor?: string;
  stacking?: string;
}

export interface Floor extends TenantRow {
  project_id: string;
  label: string;
  defaults: FloorDefaults;
  /** Factory order number for this floor's batch — shown in the header for invoicing (Mike). */
  order_number: string;
  /** Number of site trips for this floor — invoicing input (Mike). */
  trips: number | null;
}

export type UnitStatus = "active" | "na" | "done";

/** Install lifecycle: null = not started, "staged" = 🟢 ready/handoff, "done" = ✅ */
export type InstallStatus = null | "staged" | "done";

export interface Unit extends TenantRow {
  floor_id: string;
  number: string;
  status: UnitStatus;
  /**
   * Free-text field note for the unit — punch-list reality from the job site:
   * "shim", "needs fascia", "PRIORITY", swap tracking. Not exported to the
   * factory spreadsheet.
   */
  note: string;
  /** Install progress, independent of measure status. Both steps optional. */
  install: InstallStatus;
  /**
   * ⚠️ yellow ball: install blocked by an issue (note explains). Overrides the
   * install color until cleared; can be set at any install state.
   */
  install_blocked: boolean;
  /**
   * The block was put on by hand, with a reason of its own ("painters still
   * in BR"). Fixing the unit's last deficiency lifts an ordinary block; it
   * leaves a hold alone, because the reason has nothing to do with the
   * blinds. Only Unblock or Installed clears it. Absent on rows blocked
   * before 2026-11-23, which keep lifting on their own as they always did.
   */
  install_hold?: boolean | null;
  /**
   * Old blinds taken down in this unit/zone — a billable count (see
   * ProjectPricing.removal_per_blind_cents). Recorded per unit because that's
   * how it comes off the site walk (Four Seasons: 36/13/36/13 per side);
   * floors and the project roll up by summing. Absent on old rows = 0.
   */
  removed?: number;
  sort_order: number;
  /**
   * The crew could not get in (tenant out, door locked, no key). Independent
   * of install_blocked: blocked is OUR problem (factory/measure errors) and
   * stays internal; locked is the customer's to fix, so it is the one state
   * the PM view shows besides done. Absent on rows older than 2026-09-08.
   */
  locked?: boolean;
}

export type Deduct = null | "Dl" | "Dr" | "D";
export type ControlOverride = null | "L" | "R";

/**
 * Whose error a flagged blind is: the factory cut it wrong, or it was
 * measured wrong on site. Decides who pays for a recut (Mitch, 2026-08-27:
 * "if there are cuts that need to be made, they pay for it if it's their
 * error"). null = not attributed (yet).
 */
export type IssueFault = null | "factory" | "measure";

/**
 * A window's own measure convention, independent of its floor's.
 *
 * Four states, which the legacy boolean could not carry: absent/null inherits
 * the floor, "tight" and "finished" are the factory's two conventions, and
 * "none" is an explicit "don't note this one" even on a floor that does.
 *
 * `tight_override` was a fixed boolean column and so could only ever say
 * tight or not-noted — a finished window on a tight floor was unrepresentable.
 * That was assumed never to happen; a job in September 2026 mixed them, and
 * the crew found no Finished option on the window at all.
 */
export type MeasureOverride = null | "tight" | "finished" | "none";

export interface WindowRecord extends TenantRow {
  unit_id: string;
  /** Room tag, e.g. "LR", "BR" */
  tag_base: string;
  /** 0 = unnumbered (single window of this tag_base in the unit) */
  tag_index: number;
  /**
   * Panel widths in integer sixteenths of an inch, left to right.
   * Most windows have one panel; bay windows (e.g. 44 Charles) have 3 panels
   * sharing one tag/height/options — export emits one row per panel with the
   * same tag.
   */
  widths: number[];
  /** Height in integer sixteenths of an inch (the left side, when both are taken) */
  height: number;
  /**
   * Right-side height in sixteenths, for a drop measured at both ends
   * (Arbour lobby drapes, 2026-12). null/absent = one height only.
   */
  height_right?: number | null;
  /**
   * How many identical blinds this row represents (Cleveland Clinic style:
   * "43 1/8 x 83 x13"). Exports to the template's Q column; 1 = Q left empty.
   */
  quantity: number;
  control_override: ControlOverride;
  /**
   * Per-panel control side, parallel to `widths`. Layered on top of
   * control_override, which stays the whole-window value: a panel resolves to
   * panel_controls[i] ?? control_override ?? the floor's drive side.
   *
   * Residential only in the UI. At 15 Neighborhood the left panel of a bay
   * takes left control while the other two stay default; 44 Charles is roller
   * shades pulled by hand with no chain at all, so every panel is default
   * there, and offices generally do not bother with left hand.
   */
  panel_controls?: ControlOverride[] | null;
  /**
   * "I checked this one, it's fine." Silences this window's measurement
   * warnings on the unit screen and at export. Per window on purpose, not a
   * global off switch: the bay side-panel check has caught two real miscuts,
   * so it should be dismissed one deliberate tap at a time.
   */
  checks_ack?: boolean;
  /**
   * Per-window mount override (20 Victoria mixes mount styles on one floor).
   * null/absent = inherit the floor's mount.
   */
  mount_override?: StoredMountType;
  /**
   * LEGACY per-window tight override. Kept in sync by writers so a phone on
   * an older bundle still reads tight windows correctly; readers prefer
   * `measure_override` and fall back here.
   */
  tight_override?: boolean | null;
  /** This window's measure convention; absent/null inherits the floor's. */
  measure_override?: MeasureOverride;
  deduct: Deduct;
  /**
   * Chain length in whole inches, exported to the template's Chain column.
   * The Instructions sheet defines that column as "Chain length value (e.g.,
   * 72, 48, 60)" but no file in the corpus ever used it — lengths were typed
   * into Notes instead ("Requires 160\" chain" at Citi). null = unspecified.
   */
  chain_length?: number | null;
  /**
   * Legacy qualitative flag, superseded by chain_length. Still honoured for
   * rows written before that field existed (dozens of Arbour rows carry
   * "LONGER CHAIN" in their notes), but a window with a chain_length exports
   * the number instead of the phrase.
   */
  longer_chain: boolean;
  /** Per-window motorization override; null/absent inherits the floor. */
  motorized_override?: boolean | null;
  /**
   * Install-issue note for this one blind ("cut 1/4 short", "wrong fabric"),
   * recorded when a unit is blocked. Punch-list reality like Unit.note —
   * never exported to the factory measure sheet. Empty/absent = no issue.
   */
  issue_note?: string;
  /** Who caused the flagged issue — see IssueFault. Absent on old rows. */
  issue_fault?: IssueFault;
  /** This blind needs a recut/remake (factory pays when issue_fault is "factory"). */
  issue_recut?: boolean;
  /**
   * When the issue was fixed on site. The issue itself stays — note, fault,
   * recut — so the record of what was wrong survives (Mitch, 2026-10-23: "the
   * issue still shows, so we have it to track, but we can show that we have
   * addressed the deficiency"). Set = no longer open: the unit is not held
   * yellow for it and it leaves the open deficiency list. Null/absent = open.
   */
  issue_fixed_at?: string | null;
  /** What was done, e.g. "Shimmed, New blind installed". */
  issue_fix_note?: string;
  /** This window's own Elite portal choices; set from the Portal sheet. */
  portal_override?: PortalOverride | null;
  note: string;
  sort_order: number;
}

/**
 * A job-site photo attached to a unit's note ("here's the issue I mean").
 * The image itself is stored inline as a compressed JPEG data URL (~150-250KB
 * at 1280px): it rides the existing row sync — offline-first, last-write-wins,
 * visible on the whole crew's phones — with no separate blob-storage upload
 * path to fail in a dead zone.
 */
export interface UnitPhoto extends TenantRow {
  unit_id: string;
  /** data:image/jpeg;base64,... */
  data: string;
}

/**
 * A record of one export of a floor to the factory workbook.
 *
 * Stores the ExportInput that produced the file rather than the .xlsx bytes:
 * buildWorkbook is a pure function, so the snapshot both regenerates the
 * byte-identical workbook on demand ("what did we send on the 12th?") and
 * supports a structural, window-by-window diff against the next export.
 * Saved bytes would only tell us that something changed, never what.
 *
 * The type-only import below is erased at compile time, so this does not
 * create a runtime cycle with lib/export/exporter.ts.
 */
export interface ExportRecord extends TenantRow {
  floor_id: string;
  /** ISO timestamp of when the workbook was generated. */
  exported_at: string;
  filename: string;
  /** Blind count at export time (panels x quantity), shown in the history list. */
  blind_count: number;
  /** The exact input passed to buildWorkbook, carrying row ids for diffing. */
  input: import("./export/exporter").ExportInput;
}

/**
 * An installer company: the tenant boundary. Everything else in this file
 * belongs to exactly one of these, and the server enforces it.
 *
 * Branding is stored here and consumed by quoting later — a quote goes out
 * under the company's name, not ours.
 */
export interface Company extends SyncedRow {
  name: string;
  /** Compressed data URL, same inline pattern as unit photos. "" = none. */
  logo: string;
  /** Hex like "#0D6E6A", or "" to use the app default. */
  accent_color: string;
  /** Free text printed at the foot of a quote. */
  quote_footer: string;
  /** Billing identity printed on invoices. Absent = never filled in. */
  billing?: CompanyBilling | null;
}

/**
 * Who the invoice is *from*. One jsonb column rather than eight text ones,
 * the same call as projects.pricing, and for the same reason: it is one
 * cohesive thing the UI edits as a unit.
 *
 * `hst_number` is not decoration. A Canadian invoice over $30 must carry the
 * supplier's GST/HST registration number for the customer to claim an input
 * tax credit, so leaving it blank is what makes an invoice get bounced back.
 */
export interface CompanyBilling {
  /** Registered name, when it differs from the trading name. "" = use `name`. */
  legal_name: string;
  /** Multi-line; printed as written. */
  address: string;
  email: string;
  phone: string;
  /** GST/HST registration number, e.g. "12345 6789 RT0001". */
  hst_number: string;
  /** Invoice number prefix, e.g. "KIS" -> "KIS-0001". */
  invoice_prefix: string;
  /** Default payment terms, e.g. "Net 30". */
  payment_terms: string;
  /** How to pay — e-transfer address, cheque payee, banking details. */
  payment_instructions: string;
  /** Default bill-to block for a new invoice — the office most jobs bill to. */
  default_bill_to: string;
  /**
   * The company's standard rates, applied to every job. Integer cents; null
   * = that line is not billed. These moved here from per-project pricing on
   * 2026-09-06: a crew charges the same install rate on every job, so the
   * project screen now asks only for what varies — the contract and the
   * quoted count.
   */
  removal_per_blind_cents?: number | null;
  install_per_blind_cents?: number | null;
  motorized_premium_cents?: number | null;
  trip_charge_cents?: number | null;
}

export type MemberRole = "admin" | "member";
/** "invited" until that address first signs in; the sign-in is the acceptance. */
export type MemberStatus = "invited" | "active";

export interface Membership extends SyncedRow {
  company_id: string;
  /** Null until the invited person first signs in. */
  user_id: string | null;
  email: string;
  role: MemberRole;
  status: MemberStatus;
}

/**
 * One row of an invoice. Deliberately a plain editable shape rather than a
 * `InvoiceLine` from lib/pricing.ts: those are computed from live counts,
 * these are what Mike decided to bill and are frozen alongside the totals.
 */
export interface InvoiceLineItem {
  /** Local uuid — a stable React key that survives reordering and edits. */
  id: string;
  label: string;
  /** null renders as a lump sum with no qty x rate breakdown. */
  qty: number | null;
  unit_cents: number | null;
  amount_cents: number;
}

/** draft is editable; sent and paid are frozen (see the invoicing spec). */
export type InvoiceStatus = "draft" | "sent" | "paid";

/**
 * The issuer block, copied onto the invoice when it is issued so a later
 * rename or address change never rewrites a document already sent.
 */
export interface InvoiceIssuer {
  name: string;
  address: string;
  email: string;
  phone: string;
  hst_number: string;
  /** Compressed JPEG data URL, or "" — same field as Company.logo. */
  logo: string;
}

/**
 * A numbered invoice (see docs/superpowers/specs/2026-09-02-invoicing-design.md).
 *
 * Every money field is a stored integer-cent SNAPSHOT, never recomputed on
 * read: the Money card follows the job as it changes, an invoice must not.
 * `hst_rate` is stored for the same reason — a rate change must not restate
 * last year's invoices.
 */
export interface InvoiceRecord extends TenantRow {
  project_id: string;
  /** e.g. "KIS-0007". User-editable; duplicates are flagged, not blocked. */
  number: string;
  /** "YYYY-MM-DD" — a calendar date, not a timestamp. */
  issue_date: string;
  /** "YYYY-MM-DD", or "" for no due date. */
  due_date: string;
  status: InvoiceStatus;
  /** ISO timestamps of the status transitions; null until they happen. */
  sent_at: string | null;
  paid_at: string | null;
  /** Multi-line bill-to block, printed as written. */
  bill_to: string;
  /** Their reference — PO, work order, or the factory order number. */
  po_number: string;
  /** Payment terms as printed, e.g. "Net 30". */
  terms: string;
  lines: InvoiceLineItem[];
  /** Fraction, e.g. 0.13. Snapshot of HST_RATE at issue time. */
  hst_rate: number;
  subtotal_cents: number;
  hst_cents: number;
  total_cents: number;
  /** Printed under the totals. */
  note: string;
  /** How to pay, copied from company billing at issue time. */
  payment_instructions: string;
  issuer: InvoiceIssuer;
}

/**
 * A link handed to an external project manager for ONE project (see
 * docs/superpowers/specs/2026-09-06-pm-view-design.md). The token is the
 * whole authorisation; setting revoked_at kills it on their next request.
 */
export interface ProjectShare extends TenantRow {
  project_id: string;
  token: string;
  /** Who holds it, e.g. "Pentacon PM". Stamped as raised_by on their flags. */
  label: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

export type DeficiencyStatus = "open" | "resolved";

/**
 * One problem with a unit or a blind, open until it is fixed. Raised by a PM
 * through their share link, or by the crew (raised_by "Crew", no share).
 *
 * Each problem is its own row so each is completed on its own and the record
 * of it stays (Mitch, 2026-10-23: "we complete 'needs 1/8 cut off', then add
 * 'stain on blind, needs replacement' later — those should be two separate
 * completable deficiencies"). This replaced the single issue_note/fault/recut
 * set on the window, which could only ever hold one problem at a time.
 *
 * fault, recut and fix_note are ours — the PM view returns only the
 * deficiencies raised through that PM's own link, and never these fields.
 */
export interface Deficiency extends TenantRow {
  project_id: string;
  unit_id: string;
  /** Null when the complaint is about the unit as a whole. */
  window_id: string | null;
  share_id: string | null;
  note: string;
  raised_by: string;
  raised_at: string;
  status: DeficiencyStatus;
  /** When it was fixed. */
  resolved_at: string | null;
  /** Whose error — decides who pays a recut. Crew-raised only. */
  fault?: IssueFault;
  /** Needs a recut / remake. */
  recut?: boolean;
  /** What was done, e.g. "Shimmed, New blind installed". */
  fix_note?: string;
}

/**
 * Why the crew went to site. Measure and install are the two halves of the
 * job; a revisit is a return for something that went wrong (which is often
 * not billable — see Trip.billable); "other" covers a site meeting, a drop-off
 * or anything else worth a line on the invoice.
 */
export type TripPurpose = "measure" | "install" | "revisit" | "other";

/**
 * One visit to a project's site, for invoicing.
 *
 * Attached to the PROJECT, not a floor: a trip is a van arriving at a
 * building, and one visit routinely covers several batches. (A per-floor
 * `trips` count existed from 2026-08-21 and was never filled in on a single
 * floor of any job — the shape did not match the work. Floor.trips is kept
 * only so old rows still parse.)
 *
 * `date` is a plain calendar date ("2026-09-08"), not a timestamp: what
 * matters for billing is which day the van went, and a timestamp would drag
 * timezones into a number the crew reads off a calendar.
 */
export interface Trip extends TenantRow {
  project_id: string;
  /** Calendar date, "YYYY-MM-DD". */
  date: string;
  purpose: TripPurpose;
  /**
   * Whether this trip goes on the invoice. A return visit to fix our own
   * measuring error is still worth logging — it is what the mistake cost —
   * but the customer does not pay for it (Mitch's rule: "they pay for it if
   * it's their error").
   */
  billable: boolean;
  note: string;
}

/**
 * A deficiency fix run: the flagged blinds on chosen floors, gathered into one
 * list the crew works down on site and then bills from (44 Charles Batch 4,
 * 2026-10-16: "we need to bill for all the fixes").
 *
 * A batch is its own record rather than a state on the windows because a fix
 * has to outlive the flag it fixed: marking a blind fixed clears its ⚠, and
 * the invoice still needs to say what was wrong and what was done.
 */
export interface FixBatch extends TenantRow {
  project_id: string;
  name: string;
  /** The floors the batch was gathered from, so new flags can be pulled in. */
  floor_ids: string[];
  /** Charge per fix (one panel), integer cents. null = not set yet. */
  rate_cents: number | null;
  created_at: string;
}

/** open = still to do; fixed = done on site; cant = could not be fixed here. */
export type FixStatus = "open" | "fixed" | "cant";

/**
 * One flagged blind in a fix batch. One row per blind, not per batch, so two
 * installers ticking off fixes on two phones never overwrite each other.
 *
 * The problem, fault and labels are SNAPSHOTS taken when the batch was made:
 * fixing a blind clears its flag on the window, and the record of what was
 * wrong must not go with it.
 */
export interface FixItem extends TenantRow {
  batch_id: string;
  project_id: string;
  floor_id: string;
  unit_id: string;
  window_id: string;
  /** The deficiency this entry fixes. Null on entries from before 2026-10-23. */
  deficiency_id?: string | null;
  unit_number: string;
  /** "LR1", as exported. */
  blind_label: string;
  panels: number;
  problem: string;
  fault: IssueFault;
  recut: boolean;
  /** Whether the unit was ⚠ blocked when gathered, so an undo can restore it. */
  unit_was_blocked: boolean;
  status: FixStatus;
  /** What was done, e.g. "Shimmed, cut down 1/4". */
  fix_note: string;
  /** How many fixes this blind bills as — one per panel worked on. */
  qty: number;
  /** Off for our own measure errors: logged, not charged. */
  billable: boolean;
  fixed_at: string | null;
  /** The invoice this fix was billed on; null until then. */
  invoice_id: string | null;
  sort_order: number;
}
