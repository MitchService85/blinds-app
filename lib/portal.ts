// Turns a floor's measurements into Elite e-PIC One portal lines: one entry
// per blind, fields in the portal's own order and spelling, so the order can
// be keyed in (or scripted) top to bottom without a phone call.
import { windowDefaults, windowProduct } from "./covering";
import { floorToEighth, formatFraction } from "./fractions";
import {
  effectiveMotorized,
  panelControl,
  panelDeduct,
  windowMeasure,
  windowMount,
  windowTagLabel,
} from "./export/shared";
import {
  CHAIN_LOOPS,
  CHARGER,
  DRAPERY_FABRICS,
  REMOTE_16CH,
  REMOTE_1CH,
  REMOTE_5CH,
  ROLLER_FABRICS,
  ROLLER_LIMITS,
} from "./portal-options";
import type { FloorDefaults, PortalSpec, Unit, WindowRecord } from "./types";
import { sortUnitsForDisplay } from "./unit-sort";

/** What the last Elite order (Ken O'Con 319B) used, so a new floor starts there. */
export const DEFAULT_PORTAL: PortalSpec = {
  product: "roller",
  fabrics: {},
  cassette: "S-325 CASSETTE",
  cassette_colour: "White",
  bottom_rail: "FABRIC WRAP - White",
  manual_control: "CHAINGUARD",
  chain_type: "COLOUR COORDINATED",
  motor: "SOMFY SONESSE ULTRA 30 WIREFREE RTS MOTOR (1003310)",
  remotes: true,
  chargers: 1,
  lining: "NONE",
  header_style: "RIPPLEFOLD",
  fullness: "80%",
  stacking: "CENTRE SPLIT",
  returns: "NONE",
  track: "10/14 STANDARD TRACK - White",
  brackets: "CEILING MOUNT BRACKET (508-0102) - White",
  carrier: "RIPPLEFOLD 80% FULLNESS (SNAP CARRIERS) - White",
  master_carrier: "BUTT MASTER CARRIER - White",
  // Elite recommends a rod on manual drapes: pulling a 12' panel by the
  // fabric wears it. 4ft reaches the master from the floor on a lobby drop.
  control_rod: "4FT. - White",
  drapery_motor: "SOMFY GLYDEA ULTRA 35 120V AC - RTS",
};

export function portalSpec(defaults: Pick<FloorDefaults, "portal">): PortalSpec {
  const p = defaults.portal ?? {};
  return { ...DEFAULT_PORTAL, ...p, fabrics: { ...(p.fabrics ?? {}) } };
}

/**
 * Where a room's fabric is stored. A living room on a mixed floor has a shade
 * fabric and a drape fabric, so the floor's second product gets its own key.
 */
export function fabricKey(spec: Pick<PortalSpec, "product">, product: PortalSpec["product"], tag: string): string {
  return product === spec.product ? tag : `${product}:${tag}`;
}

export interface PortalField {
  label: string;
  value: string;
}

export interface PortalItem {
  windowId: string;
  unitNumber: string;
  tagBase: string;
  tag: string;
  product: PortalSpec["product"];
  motorized: boolean;
  fields: PortalField[];
  warnings: string[];
}

type PortalUnit = Pick<Unit, "id" | "number" | "status" | "sort_order" | "deleted">;

function size(sixteenths: number): string {
  return formatFraction(floorToEighth(sixteenths));
}

/** Smallest portal loop that is at least the measured chain length. */
export function chainLoop(w: Pick<WindowRecord, "chain_length" | "longer_chain">): {
  value: string;
  warning?: string;
} {
  if (w.chain_length == null) {
    return w.longer_chain
      ? { value: "DEFAULT CONTROL LENGTH", warning: "Marked longer chain with no length: pick a loop" }
      : { value: "DEFAULT CONTROL LENGTH" };
  }
  const loop = CHAIN_LOOPS.find((l) => l >= w.chain_length!);
  return loop
    ? { value: `${loop}" LOOP` }
    : { value: '108" LOOP', warning: `${w.chain_length}" chain is longer than the portal's 108" loop` };
}

/** One remote per room, sized to the motorized blinds it has to cover. */
export function remoteFor(blinds: number): string {
  if (blinds <= 1) return REMOTE_1CH;
  if (blinds <= 5) return REMOTE_5CH;
  return REMOTE_16CH;
}

export function buildPortalItems(
  floor: FloorDefaults,
  units: PortalUnit[],
  windows: WindowRecord[]
): PortalItem[] {
  const spec = portalSpec(floor);
  const live = sortUnitsForDisplay(units.filter((u) => !u.deleted && u.status !== "na"));
  const byUnit = new Map<string, WindowRecord[]>();
  for (const w of windows) {
    if (w.deleted) continue;
    byUnit.set(w.unit_id, [...(byUnit.get(w.unit_id) ?? []), w]);
  }

  // Motorized blinds per room, for sizing each room's remote.
  const roomCount = new Map<string, number>();
  for (const u of live) {
    for (const w of byUnit.get(u.id) ?? []) {
      if (!effectiveMotorized(windowDefaults(floor, w), w.motorized_override)) continue;
      const key = `${u.id}|${windowProduct(w, { portal: spec })}|${w.tag_base}`;
      roomCount.set(key, (roomCount.get(key) ?? 0) + w.widths.length * (w.quantity ?? 1));
    }
  }
  const remoteGiven = new Set<string>();
  let chargersLeft = spec.chargers;

  const items: PortalItem[] = [];
  for (const u of live) {
    const ws = (byUnit.get(u.id) ?? []).sort((a, b) => a.sort_order - b.sort_order);
    for (const w of ws) {
      const o = w.portal_override ?? {};
      const product = windowProduct(w, { portal: spec });
      const defaults = windowDefaults(floor, w);
      const motorized = effectiveMotorized(defaults, w.motorized_override);
      const measure = windowMeasure(defaults, w.mount_override, w.tight_override, w.measure_override);
      const mount = windowMount(defaults, w.mount_override);
      const fabric = o.fabric ?? spec.fabrics[fabricKey(spec, product, w.tag_base)] ?? "";
      // A room named after its unit (a "Lobby" unit with Lobby drapes) is tagged
      // once: LOBBY1, not LOBBY-LOBBY1.
      const label = windowTagLabel(w);
      const tag = (
        w.tag_base.toLowerCase() === u.number.toLowerCase() ? label : `${u.number}-${label}`
      ).toUpperCase();
      const room = `${u.id}|${product}|${w.tag_base}`;

      w.widths.forEach((width, panel) => {
        const warnings: string[] = [];
        const f: PortalField[] = [];
        const add = (label: string, value: string) => f.push({ label, value });

        add("Quantity", String(w.quantity ?? 1));
        add("Fabric", fabric);
        if (!fabric) warnings.push(`No fabric set for ${w.tag_base || "untagged"} windows`);
        else if (!(product === "roller" ? ROLLER_FABRICS : DRAPERY_FABRICS).includes(fabric)) {
          warnings.push(`"${fabric}" is not on the portal's ${product} fabric list`);
        }
        add("Width", width > 0 ? size(width) : "");
        add("Height", w.height > 0 ? size(w.height) : "");
        if (width <= 0) warnings.push("No width entered");
        if (w.height <= 0) warnings.push("No height entered");
        if (w.height_right != null && size(w.height_right) !== size(w.height)) {
          warnings.push(
            `Left height ${size(w.height)}, right ${size(w.height_right)}: the portal takes one, pick which`
          );
        }

        const tight = measure === "tight" || (measure == null && mount === "inside");
        const finished = measure === "finished" || (measure == null && mount === "outside");
        const suffix = product === "drapery" ? " MOUNT" : "";
        add(
          "Measurement / Mount",
          tight ? `TIGHT (INSIDE${suffix})` : finished ? `FINISHED (OUTSIDE${suffix})` : ""
        );
        if (!tight && !finished) warnings.push("Not marked tight or finished: the portal needs one");
        if ((measure === "tight" && mount === "outside") || (measure === "finished" && mount === "inside")) {
          warnings.push(`Measured ${measure} but ${mount} mount: the portal has one setting for both`);
        }

        if (product === "roller") {
          const [minW, maxW] = ROLLER_LIMITS.width;
          const [minH, maxH] = ROLLER_LIMITS.height;
          if (width > 0 && (width / 16 < minW || width / 16 > maxW)) warnings.push(`Width outside the portal's ${minW}-${maxW}"`);
          if (w.height > 0 && (w.height / 16 < minH || w.height / 16 > maxH)) warnings.push(`Height outside the portal's ${minH}-${maxH}"`);
          add("Model / Hardware", spec.cassette);
          add("Cassette Colour", spec.cassette_colour);
          add("Control Type", motorized ? "MOTORIZED" : spec.manual_control);
          add("Control Side", panelControl(w, panel, defaults.drive) === "L" ? "LEFT" : "RIGHT");
          if (!motorized && spec.manual_control.startsWith("CHAINGUARD")) {
            const loop = chainLoop(w);
            add("Chain Type", spec.chain_type);
            add("Control Length", loop.value);
            if (loop.warning) warnings.push(loop.warning);
          }
          add("Bottom Rail", spec.bottom_rail);
        } else {
          add("Lining", spec.lining);
          add("Header Style", spec.header_style);
          add("Fabric Fullness", spec.fullness);
          add("Stacking", o.stacking ?? spec.stacking);
          if (!o.stacking && !floor.portal?.stacking) {
            warnings.push(`Stack not picked: this says ${spec.stacking.toLowerCase()}`);
          }
          add("Returns", spec.returns);
          add("Track Model", spec.track);
          add("Mounting Brackets", spec.brackets);
          add("Carrier Type & Colour", spec.carrier);
          add("Master Carrier Type", spec.master_carrier);
          if (!motorized) add("Control Rod / Fling Rod", spec.control_rod);
          if (motorized && !spec.track.includes("MOTORIZED")) {
            warnings.push("Motorized drapery needs a MOTORIZED track");
          }
          const ripple = spec.header_style === "RIPPLEFOLD";
          if (ripple !== spec.carrier.startsWith("RIPPLEFOLD")) {
            warnings.push(`${spec.header_style} needs ${ripple ? "snap (ripplefold)" : "hook (pinch pleat)"} carriers`);
          }
        }

        add("Tag/Room", tag);

        if (motorized) {
          add("Motor", o.motor ?? (product === "roller" ? spec.motor : spec.drapery_motor));
          if (product === "roller") {
            add("Power", chargersLeft > 0 ? CHARGER : "NO");
            if (chargersLeft > 0) chargersLeft--;
          }
          if (spec.remotes && !remoteGiven.has(room)) {
            remoteGiven.add(room);
            add("Remote", remoteFor(roomCount.get(room) ?? 1));
          } else {
            add("Remote", "NO");
          }
        }

        // Per panel, as on the factory sheet: a bay is only ever trimmed at its
        // outer edges, so its middle blind says nothing.
        const deduct = product === "roller" ? panelDeduct(w.deduct, panel, w.widths.length) : null;
        const special = [
          // Elite hides the reverse roll checkbox on a cassette, so it goes in words.
          product === "roller" && defaults.roll ? "Reverse roll" : "",
          deduct
            ? `Deduct ${defaults.d_value ? `${defaults.d_value}" ` : ""}${deduct === "Dl" ? "left" : deduct === "Dr" ? "right" : "both sides"}`
            : "",
          w.note.trim(),
          defaults.extra_note.trim(),
        ].filter(Boolean);
        if (special.length) add("Special Instruction", special.join(". "));

        items.push({
          windowId: w.id,
          unitNumber: u.number,
          tagBase: w.tag_base,
          tag,
          product,
          motorized,
          fields: f,
          warnings,
        });
      });
    }
  }
  return items;
}
