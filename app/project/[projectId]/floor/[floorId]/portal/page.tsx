"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { getFloor, getProject, listUnits, listWindows, updateFloor, upsertWindow } from "@/lib/db";
import type { Floor, PortalOverride, PortalSpec, Project, Unit, WindowRecord } from "@/lib/types";
import { countCovers, coverLabel, floorKind } from "@/lib/covering";
import { BackButton } from "@/components/back-button";
import { Icon } from "@/components/icon";
import { triggerSyncIfAvailable } from "@/components/trigger-sync";
import { buildPortalItems, fabricKey, portalSpec, type PortalItem } from "@/lib/portal";
import * as O from "@/lib/portal-options";

const INPUT =
  "min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900";

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  // A saved value the list no longer has still shows, so it is never lost silently.
  const words: Record<string, string> = { "": "Not picked", roller: "Blind", drapery: "Drape" };
  const all = options.includes(value) || !value ? options : [value, ...options];
  return (
    <label className="block">
      <div className="mb-1 text-xs text-neutral-500">{label}</div>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
        {all.map((o) => (
          <option key={o} value={o}>
            {words[o] ?? o}
          </option>
        ))}
      </select>
    </label>
  );
}

function FabricInput({
  label,
  value,
  listId,
  onChange,
}: {
  label: string;
  value: string;
  listId: string;
  onChange: (v: string) => void;
}) {
  // Shown from here while typing: waiting on the saved copy to come back
  // jumped the cursor to the end, so a fix mid-word came out scrambled.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <label className="block">
      <div className="mb-1 text-xs text-neutral-500">{label}</div>
      <input
        list={listId}
        value={typed ?? value}
        onBlur={() => setTyped(null)}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(e.target.value);
        }}
        placeholder="Start typing, e.g. ProWeave S BO"
        className={INPUT}
      />
    </label>
  );
}

const ORDER_HEADER: Record<PortalSpec["product"], string> = {
  roller: "Group ROLLER SHADES · Product ROLLER SHADES / ROULEAUX · Model - CASSETTE · Linked Shades NO · Side Channels NO",
  drapery: "Group DRAPERY · Product DRAPERY FABRIC & HARDWARE · Model DRAPERY",
};

function itemText(i: PortalItem, n: number): string {
  return [`${n}. ${i.tag} (${i.product})`, ...i.fields.map((f) => `   ${f.label}: ${f.value}`)].join("\n");
}

/**
 * The floor as Elite's e-PIC One order form wants it. The portal carries each
 * saved item's settings into the next, so a field that changed from the line
 * above is the one to touch; everything else is greyed.
 */
export default function PortalSheetPage() {
  const { projectId, floorId } = useParams<{ projectId: string; floorId: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [windows, setWindows] = useState<WindowRecord[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** null until the first load decides: open when the floor was never set up. */
  const [settingsOpen, setSettingsOpen] = useState<boolean | null>(null);

  async function load() {
    const [p, f, us] = await Promise.all([getProject(projectId), getFloor(floorId), listUnits(floorId)]);
    const ws = (await Promise.all(us.map((u) => listWindows(u.id)))).flat();
    setProject(p ?? null);
    setFloor(f ?? null);
    setSettingsOpen((open) => open ?? !Object.keys(f?.defaults.portal ?? {}).some((k) => k !== "product"));
    setUnits(us);
    setWindows(ws);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, floorId]);

  const items = useMemo(
    () => (floor ? buildPortalItems(floor.defaults, units, windows) : []),
    [floor, units, windows]
  );

  if (!project || !floor) return <main className="p-4 text-sm text-neutral-500">Loading…</main>;

  const spec = portalSpec(floor.defaults);
  // One fabric per room and product: a room can have a shade and a drape.
  const rooms = [
    ...new Map(
      items.map((i) => {
        const key = fabricKey(spec, i.product, i.tagBase);
        return [key, [key, i.tagBase, i.product] as const];
      })
    ).values(),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  const products = new Set(items.map((i) => i.product));
  const warningCount = items.reduce((n, i) => n + i.warnings.length, 0);
  const listed = new Set(items.map((i) => windows.find((w) => w.id === i.windowId)?.unit_id));
  const unmeasured = units.filter((u) => u.status !== "na" && !listed.has(u.id)).map((u) => u.number);

  async function patchSpec(patch: Partial<PortalSpec>) {
    if (!floor) return;
    const next = await updateFloor(floor.id, {
      defaults: { ...floor.defaults, portal: { ...floor.defaults.portal, ...patch } },
    });
    setFloor(next);
    triggerSyncIfAvailable();
  }

  async function patchWindow(id: string, patch: PortalOverride) {
    const w = windows.find((x) => x.id === id);
    if (!w) return;
    const merged: PortalOverride = { ...w.portal_override, ...patch };
    for (const k of Object.keys(merged) as Array<keyof PortalOverride>) if (!merged[k]) delete merged[k];
    await upsertWindow({ ...w, portal_override: Object.keys(merged).length ? merged : null });
    await load();
    triggerSyncIfAvailable();
  }

  async function copyAll() {
    const text = [
      `${project!.name} · ${floor!.label}`,
      ...[...products].map((p) => ORDER_HEADER[p]),
      "",
      ...items.map((i, n) => itemText(i, n + 1)),
    ].join("\n");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <main className="flex flex-1 flex-col gap-5 p-4 pb-12">
      <header className="flex items-center gap-3">
        <BackButton href={`/project/${projectId}/floor/${floorId}/export`} label="Back to export" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">Elite portal sheet</h1>
          <div className="text-sm text-neutral-500">
            {project.name} · {floor.label} · {coverLabel(countCovers(windows, floor.defaults), floorKind(floor.defaults))}
          </div>
        </div>
      </header>

      <datalist id="roller-fabrics">
        {O.ROLLER_FABRICS.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <datalist id="drapery-fabrics">
        {O.DRAPERY_FABRICS.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>

      <details
        open={settingsOpen ?? false}
        onToggle={(e) => setSettingsOpen(e.currentTarget.open)}
        className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800"
      >
        <summary className="min-h-11 cursor-pointer content-center font-semibold">Floor settings</summary>
        <div className="mt-4 flex flex-col gap-4">
          <div>
            <div className="mb-2 text-sm font-medium">Fabric by room</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {rooms.map(([key, room, product]) => (
                <FabricInput
                  key={key}
                  label={`${room || "No tag"}${products.size > 1 ? (product === "roller" ? " blinds" : " drapes") : ""}`}
                  value={spec.fabrics[key] ?? ""}
                  listId={product === "roller" ? "roller-fabrics" : "drapery-fabrics"}
                  onChange={(v) => void patchSpec({ fabrics: { ...spec.fabrics, [key]: v } })}
                />
              ))}
            </div>
          </div>

          {products.has("roller") && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="text-sm font-medium sm:col-span-2">Roller shades</div>
              <Choice label="Cassette" value={spec.cassette} options={O.CASSETTES} onChange={(v) => void patchSpec({ cassette: v })} />
              <Choice label="Cassette colour" value={spec.cassette_colour} options={O.CASSETTE_COLOURS} onChange={(v) => void patchSpec({ cassette_colour: v })} />
              <Choice label="Bottom rail" value={spec.bottom_rail} options={O.BOTTOM_RAILS} onChange={(v) => void patchSpec({ bottom_rail: v })} />
              <Choice label="Manual blinds use" value={spec.manual_control} options={O.MANUAL_CONTROLS} onChange={(v) => void patchSpec({ manual_control: v })} />
              <Choice label="Chain" value={spec.chain_type} options={O.CHAIN_TYPES} onChange={(v) => void patchSpec({ chain_type: v })} />
              <Choice label="Motor" value={spec.motor} options={O.ROLLER_MOTORS} onChange={(v) => void patchSpec({ motor: v })} />
              <label className="flex min-h-11 items-center gap-3">
                <input type="checkbox" className="h-5 w-5" checked={spec.remotes} onChange={(e) => void patchSpec({ remotes: e.target.checked })} />
                <span className="text-sm">
                  One remote per room <span className="text-neutral-500">(1, 5 or 16 channel, by how many blinds)</span>
                </span>
              </label>
              <label className="block">
                <div className="mb-1 text-xs text-neutral-500">Chargers for the job</div>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={spec.chargers}
                  onChange={(e) => void patchSpec({ chargers: Math.max(0, Number(e.target.value) || 0) })}
                  className={INPUT}
                />
              </label>
            </div>
          )}

          {products.has("drapery") && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="text-sm font-medium sm:col-span-2">Drapery</div>
              <Choice label="Lining" value={spec.lining} options={O.LININGS} onChange={(v) => void patchSpec({ lining: v })} />
              <Choice label="Header style" value={spec.header_style} options={O.HEADER_STYLES} onChange={(v) => void patchSpec({ header_style: v })} />
              <Choice label="Fullness" value={spec.fullness} options={O.FULLNESS} onChange={(v) => void patchSpec({ fullness: v })} />
              <Choice label="Stacking" value={floor.defaults.portal?.stacking ?? ""} options={["", ...O.STACKING]} onChange={(v) => void patchSpec({ stacking: v })} />
              <Choice label="Returns" value={spec.returns} options={O.RETURNS} onChange={(v) => void patchSpec({ returns: v })} />
              <Choice label="Track" value={spec.track} options={O.TRACKS} onChange={(v) => void patchSpec({ track: v })} />
              <Choice label="Brackets" value={spec.brackets} options={O.BRACKETS} onChange={(v) => void patchSpec({ brackets: v })} />
              <Choice label="Carriers" value={spec.carrier} options={O.CARRIERS} onChange={(v) => void patchSpec({ carrier: v })} />
              <Choice label="Master carrier" value={spec.master_carrier} options={O.MASTER_CARRIERS} onChange={(v) => void patchSpec({ master_carrier: v })} />
              <Choice label="Control rod (manual)" value={spec.control_rod} options={O.CONTROL_RODS} onChange={(v) => void patchSpec({ control_rod: v })} />
              <Choice label="Motor (motorized)" value={spec.drapery_motor} options={O.DRAPERY_MOTORS} onChange={(v) => void patchSpec({ drapery_motor: v })} />
              <p className="text-xs text-neutral-500 sm:col-span-2">
                Portal note: drapery height includes the track; the finished drape rests about 1/2&quot; off the floor.
              </p>
            </div>
          )}
        </div>
      </details>

      <section className="flex flex-col gap-2 rounded-xl bg-neutral-100 p-3 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
        <div>
          <span className="font-medium">Order:</span> Tag Name {project.name.toUpperCase()} · Ship-Via if picking up: CWO PICK UP
        </div>
        {[...products].map((p) => (
          <div key={p}>
            <span className="font-medium">Every {p === "roller" ? "blind" : "drape"}:</span> {ORDER_HEADER[p]}
          </div>
        ))}
      </section>

      <div className="flex items-center gap-3">
        <div className="flex-1 text-sm">
          {warningCount > 0 ? (
            <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300">
              <Icon name="alert" size={14} /> {warningCount} thing{warningCount === 1 ? "" : "s"} to fix before entering
            </span>
          ) : (
            <span className="text-neutral-500">{items.length === 0 ? "Nothing measured yet" : "Nothing to fix"}</span>
          )}
          {unmeasured.length > 0 && (
            <span className="mt-1 block text-neutral-700 dark:text-neutral-300">
              Not on this list, nothing measured: {unmeasured.slice(0, 12).join(", ")}
              {unmeasured.length > 12 && ` and ${unmeasured.length - 12} more`}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void copyAll()}
          className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-medium active:bg-neutral-100 dark:border-neutral-700 dark:active:bg-neutral-800"
        >
          {copied ? "Copied" : "Copy all"}
        </button>
      </div>

      <ol className="flex flex-col gap-3">
        {items.map((item, n) => {
          const prev = items[n - 1];
          const w = windows.find((x) => x.id === item.windowId);
          const o = w?.portal_override ?? {};
          return (
            <li key={`${item.windowId}-${n}`} className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-sm text-neutral-500">{n + 1}.</span>
                <span className="flex-1 font-semibold">{item.tag}</span>
                <span className="text-xs text-neutral-500">{item.product === "roller" ? "Blind" : "Drape"}</span>
                <button
                  type="button"
                  onClick={() => setEditing(editing === item.windowId ? null : item.windowId)}
                  className="min-h-11 rounded-lg px-3 text-sm font-medium text-blue-600 active:bg-blue-50 dark:text-blue-400 dark:active:bg-blue-950"
                >
                  {editing === item.windowId ? "Done" : "Change"}
                </button>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {item.fields.map((f) => {
                  const same = prev?.fields.find((p) => p.label === f.label)?.value === f.value;
                  return (
                    <div key={f.label} className="contents">
                      <dt className="text-neutral-500">{f.label}</dt>
                      <dd className={same ? "text-neutral-600 dark:text-neutral-400" : "font-medium"}>{f.value || "—"}</dd>
                    </div>
                  );
                })}
              </dl>
              {item.warnings.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  {item.warnings.map((msg) => (
                    <li key={msg} className="flex items-start gap-1">
                      <Icon name="alert" size={12} /> {msg}
                    </li>
                  ))}
                </ul>
              )}
              {editing === item.windowId && (
                <div className="mt-3 grid grid-cols-1 gap-3 border-t border-neutral-200 pt-3 sm:grid-cols-2 dark:border-neutral-800">
                  {/* Only where the floor has both: the way to fix one entered as the wrong kind. */}
                  {floor.defaults.mixed && (
                    <Choice
                      label="Blind or drape"
                      value={item.product}
                      options={["roller", "drapery"]}
                      onChange={(v) => void patchWindow(item.windowId, { product: v as PortalOverride["product"] })}
                    />
                  )}
                  <FabricInput
                    label={`Fabric (blank = ${item.tagBase || "room"} fabric)`}
                    value={o.fabric ?? ""}
                    listId={item.product === "roller" ? "roller-fabrics" : "drapery-fabrics"}
                    onChange={(v) => void patchWindow(item.windowId, { fabric: v })}
                  />
                  {item.motorized && (
                    <Choice
                      label="Motor (this window)"
                      value={o.motor ?? ""}
                      options={["", ...(item.product === "roller" ? O.ROLLER_MOTORS : O.DRAPERY_MOTORS)]}
                      onChange={(v) => void patchWindow(item.windowId, { motor: v })}
                    />
                  )}
                  {item.product === "drapery" && (
                    <Choice
                      label="Stacking (this window)"
                      value={o.stacking ?? ""}
                      options={["", ...O.STACKING]}
                      onChange={(v) => void patchWindow(item.windowId, { stacking: v })}
                    />
                  )}
                  <p className="text-xs text-neutral-500 sm:col-span-2">
                    {item.product === "drapery"
                      ? "Blank uses the floor setting. Size and stack are on the drape itself. Mount and motorized are in the floor's Edit."
                      : "Blank uses the floor setting. Size, mount, control side and motorized are on the blind itself."}
                  </p>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </main>
  );
}
