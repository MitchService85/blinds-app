import { describe, expect, it } from "vitest";
import { blankFloorDefaults, countCovers, coverLabel, floorKind, isDrape, setFloorKind, startFloorDefaults, windowDefaults } from "./covering";
import { checkUnitWindows } from "./checks";
import { buildExportInput } from "./export/build-input";
import { floorSettingParts } from "./floor-summary";
import { buildPortalItems, fabricKey } from "./portal";
import { windowBadges } from "./window-badges";
import type { Floor, FloorDefaults, PortalOverride, Unit, WindowRecord } from "./types";

const win = (id: string, portal_override: PortalOverride | null, extra: Partial<WindowRecord> = {}) =>
  ({
    id, unit_id: "u", tag_base: "LR", tag_index: 0, widths: [36 * 16], height: 90 * 16, quantity: 1,
    control_override: null, deduct: null, longer_chain: false, note: "", sort_order: 0, deleted: false,
    portal_override, ...extra,
  }) as WindowRecord;
const unit = { id: "u", number: "101", status: "active", sort_order: 0, deleted: false } as Unit;

const blinds: FloorDefaults = { ...blankFloorDefaults(), roll: true, measure: "tight", tight: true, extra_note: "Drill fascia" };
const drapery = setFloorKind(blankFloorDefaults(), "drapery");
const both = { ...setFloorKind(blinds, "both"), drapery: { measure: "finished" as const, mount: null, motorized: false, extra_note: "Hem low" } };
const drape = win("d", { product: "drapery", stacking: "LEFT STACK" }, { deduct: "D", widths: [200 * 16] });
const blind = win("b", { product: "roller" });

describe("changing what a floor is", () => {
  it("keeps each kind's fabrics on that kind", () => {
    const withFabrics = { ...both, portal: { ...both.portal, fabrics: { LR: "Roller cloth", "drapery:LR": "Drape cloth" } } };
    const now = setFloorKind(withFabrics, "drapery");
    expect(now.portal?.fabrics).toEqual({ LR: "Drape cloth", "roller:LR": "Roller cloth" });
    expect(setFloorKind(now, "blinds").portal?.fabrics).toEqual({ LR: "Roller cloth", "drapery:LR": "Drape cloth" });
  });
});

describe("what a floor is", () => {
  it("reads floors from before the question as blinds", () => {
    expect(floorKind(blankFloorDefaults())).toBe("blinds");
    expect(floorKind(undefined)).toBe("blinds");
  });

  it("never starts a blinds floor from a drapery one (Arbour Amenities)", () => {
    const d = startFloorDefaults("blinds", [blinds, drapery]);
    expect(floorKind(d)).toBe("blinds");
    expect(d.roll).toBe(true);
    expect(floorKind(startFloorDefaults("blinds", [drapery]))).toBe("blinds");
    expect(startFloorDefaults("drapery", [blinds]).extra_note).toBe("");
  });

  it("keeps what is already measured the same type when a floor becomes both", () => {
    expect(isDrape(win("x", null), setFloorKind(blinds, "both"))).toBe(false);
    expect(isDrape(win("x", null), setFloorKind(drapery, "both"))).toBe(true);
  });
});

describe("a floor with both", () => {
  it("gives each its own settings", () => {
    expect(windowDefaults(both, blind).extra_note).toBe("Drill fascia");
    expect(windowDefaults(both, drape)).toMatchObject({ extra_note: "Hem low", measure: "finished", tight: false });
  });

  it("counts them apart", () => {
    expect(coverLabel(countCovers([blind, drape, drape], both))).toBe("1 blind · 2 drapes");
  });

  it("shows stack only on drapes and deduct only on blinds", () => {
    const keys = (w: WindowRecord) => windowBadges(w, both).map((b) => b.key);
    expect(keys(drape)).toEqual(["stack"]);
    expect(keys({ ...blind, deduct: "D", portal_override: { stacking: "CENTRE SPLIT" } })).toEqual(["deduct"]);
  });

  it("does not hold a drape to a blind's width", () => {
    expect(checkUnitWindows(unit, [drape], both)).toEqual([]);
    expect(checkUnitWindows(unit, [{ ...blind, widths: [200 * 16] }], both)).toHaveLength(1);
    expect(checkUnitWindows(unit, [{ ...drape, height_right: 80 * 16 }], both)).toHaveLength(1);
  });

  it("leaves drapes off the factory's blind sheet", () => {
    const input = buildExportInput({
      projectName: "P", floor: { id: "f", label: "L1", defaults: both } as Floor, units: [unit],
      windowsByUnit: new Map([["u", [blind, drape]]]),
    });
    expect(input.units[0].windows.map((w) => w.id)).toEqual(["b"]);
  });

  it("keeps a room's blind and drape fabrics apart on the portal sheet", () => {
    const spec = { product: "roller" as const };
    const d = { ...both, portal: { ...both.portal, fabrics: { LR: "A", [fabricKey(spec, "drapery", "LR")]: "B" } } };
    const items = buildPortalItems(d, [unit], [blind, drape]);
    expect(items.map((i) => [i.product, i.fields.find((f) => f.label === "Fabric")?.value])).toEqual([
      ["roller", "A"],
      ["drapery", "B"],
    ]);
  });
});

it("a drapery floor's summary names no blind settings", () => {
  expect(floorSettingParts(setFloorKind(blinds, "drapery"))).toEqual(["Drapery", "Tight", "Drill fascia"]);
});
