import { describe, expect, it } from "vitest";
import { buildPortalItems, chainLoop, remoteFor } from "./portal";
import { ROLLER_FABRICS } from "./portal-options";
import type { FloorDefaults, WindowRecord } from "./types";

const defaults: FloorDefaults = {
  roll: false,
  drive: "R",
  tight: true,
  measure: "tight",
  mount: "inside",
  motorized: true,
  extra_note: "",
  d_value: "1/2",
  color_codes: { mbed: "", liv: "", bed: "", kit: "", stu: "" },
  portal: {
    fabrics: {
      Den: "ProWeave S BO Alabaster",
      MBR: "ProWeave S BO Alabaster",
      LR: "ProWeave S 3% Alabaster",
      K: "ProWeave S 3% Platinum",
    },
  },
};

let n = 0;
function win(tag_base: string, tag_index: number, w: number, h: number, extra: Partial<WindowRecord> = {}): WindowRecord {
  return {
    id: `w${++n}`,
    updated_at: "",
    deleted: false,
    unit_id: "u1",
    tag_base,
    tag_index,
    widths: [w],
    height: h,
    quantity: 1,
    control_override: null,
    deduct: null,
    longer_chain: false,
    note: "",
    sort_order: n,
    ...extra,
  };
}

const unit = { id: "u1", number: "319B", status: "active" as const, sort_order: 0, deleted: false };

// Ken O'Con 319B as ordered (quote 1436101), sizes in sixteenths.
const ken = [
  win("Den", 0, 1260, 1228),
  win("MBR", 1, 676, 1208),
  win("MBR", 2, 1016, 1208),
  win("MBR", 4, 488, 1022),
  win("LR", 1, 1536, 1220, { measure_override: "finished", mount_override: "outside" }),
  win("LR", 2, 696, 1220, { measure_override: "finished", mount_override: "outside" }),
  win("K", 1, 838, 1220),
  win("K", 2, 428, 1032, { portal_override: { motor: "SOMFY SONESSE 28 WIREFREE RTS MOTOR (1003297)" } }),
  win("MBR", 3, 316, 184, { motorized_override: false }),
];

const field = (item: { fields: { label: string; value: string }[] }, label: string) =>
  item.fields.find((f) => f.label === label)?.value;

describe("buildPortalItems", () => {
  const items = buildPortalItems(defaults, [unit], ken);

  it("reproduces the Ken O'Con order", () => {
    expect(items.map((i) => i.tag)).toEqual([
      "319B-DEN", "319B-MBR1", "319B-MBR2", "319B-MBR4", "319B-LR1", "319B-LR2", "319B-K1", "319B-K2", "319B-MBR3",
    ]);
    expect(field(items[0], "Width")).toBe("78 3/4");
    expect(field(items[0], "Height")).toBe("76 3/4");
    expect(field(items[0], "Measurement / Mount")).toBe("TIGHT (INSIDE)");
    expect(field(items[4], "Measurement / Mount")).toBe("FINISHED (OUTSIDE)");
    expect(field(items[6], "Fabric")).toBe("ProWeave S 3% Platinum");
    expect(field(items[7], "Motor")).toContain("SONESSE 28");
    expect(field(items[0], "Motor")).toContain("ULTRA 30");
  });

  it("gives each room one remote sized to its blinds, and the charger to the first", () => {
    // What Mike asked for: 1-channel for the Den, 5-channel for MBR, LR, kitchen.
    expect(items.map((i) => field(i, "Remote"))).toEqual([
      "SITUO 1 CHANNEL REMOTE (1870571)",
      "SITUO 5 CHANNEL REMOTE (1870575)", "NO", "NO",
      "SITUO 5 CHANNEL REMOTE (1870575)", "NO",
      "SITUO 5 CHANNEL REMOTE (1870575)", "NO",
      undefined,
    ]);
    expect(items.filter((i) => field(i, "Power")?.startsWith("CHARGER"))).toHaveLength(1);
    expect(field(items[0], "Power")).toContain("CHARGER");
  });

  it("gives the manual blind a chain instead of a motor", () => {
    const mbr3 = items[8];
    expect(field(mbr3, "Control Type")).toBe("CHAINGUARD");
    expect(field(mbr3, "Control Length")).toBe("DEFAULT CONTROL LENGTH");
    expect(field(mbr3, "Motor")).toBeUndefined();
    expect(items.every((i) => i.warnings.length === 0)).toBe(true);
  });

  it("warns on a room with no fabric and on a mount the portal cannot say", () => {
    const [item] = buildPortalItems(defaults, [unit], [
      win("BR", 0, 600, 900, { measure_override: "finished", mount_override: "inside" }),
    ]);
    expect(item.warnings.join(" ")).toMatch(/No fabric set for BR/);
    expect(item.warnings.join(" ")).toMatch(/finished but inside/);
  });

  it("builds drapery lines with drapery mount wording", () => {
    const d = { ...defaults, motorized: false, portal: { product: "drapery" as const, stacking: "LEFT STACK", fabrics: { LR: "Toronto Flax" } } };
    const [item] = buildPortalItems(d, [unit], [win("LR", 0, 1600, 1500, { measure_override: "finished", mount_override: "outside" })]);
    expect(field(item, "Measurement / Mount")).toBe("FINISHED (OUTSIDE MOUNT)");
    expect(field(item, "Header Style")).toBe("RIPPLEFOLD");
    expect(field(item, "Control Rod / Fling Rod")).toBe("4FT. - White");
    expect(item.warnings).toEqual([]);
  });

  it("tags a room named after its unit once, and flags uneven heights", () => {
    const d = { ...defaults, motorized: false, portal: { product: "drapery" as const, stacking: "LEFT STACK", fabrics: { Lobby: "Toronto Flax" } } };
    const lobby = { ...unit, id: "lobby", number: "Lobby" };
    const w = (i: number, extra: Partial<WindowRecord>) =>
      ({ ...win("Lobby", i, 2316, 1872, { measure_override: "finished", mount_override: "outside", ...extra }), unit_id: "lobby" });
    const [even, uneven] = buildPortalItems(d, [lobby], [w(1, { height_right: 1872 }), w(2, { height_right: 1864 })]);
    expect(even.tag).toBe("LOBBY1");
    expect(even.warnings).toEqual([]);
    expect(uneven.warnings.join(" ")).toMatch(/Left height 117, right 116 1\/2/);
  });
});

describe("helpers", () => {
  it("snaps a chain length up to a portal loop", () => {
    expect(chainLoop({ chain_length: 40, longer_chain: false }).value).toBe('48" LOOP');
    expect(chainLoop({ chain_length: 160, longer_chain: false }).warning).toMatch(/108/);
  });
  it("sizes remotes", () => {
    expect([1, 2, 5, 6].map(remoteFor)).toEqual([
      "SITUO 1 CHANNEL REMOTE (1870571)",
      "SITUO 5 CHANNEL REMOTE (1870575)",
      "SITUO 5 CHANNEL REMOTE (1870575)",
      "TELIS 16 CHANNEL REMOTE (1811081)",
    ]);
  });
  it("expands the full roller fabric list", () => {
    expect(ROLLER_FABRICS).toHaveLength(412);
    expect(ROLLER_FABRICS).toContain("ProWeave S BO Alabaster");
    expect(ROLLER_FABRICS).toContain("Beaumont | Flax");
  });
});

describe("what the portal must not get wrong", () => {
  const only = (d: FloorDefaults, w: WindowRecord) => buildPortalItems(d, [unit], [w]);
  const text = (i: { fields: { label: string; value: string }[]; warnings: string[] }) =>
    [...i.fields.map((f) => `${f.label}: ${f.value}`), ...i.warnings].join("\n");

  it("deducts only the outer sides of a bay", () => {
    const bay = only(defaults, win("LR", 0, 0, 90 * 16, { widths: [320, 640, 320], deduct: "D" })).map(text);
    expect(bay).toHaveLength(3);
    expect(bay[0]).toMatch(/1\/2.*left/i);
    expect(bay[1]).not.toMatch(/deduct/i);
    expect(bay[2]).toMatch(/1\/2.*right/i);
  });

  it("carries reverse roll", () => {
    expect(text(only({ ...defaults, roll: true }, win("LR", 0, 640, 1440))[0])).toMatch(/reverse roll/i);
    expect(text(only(defaults, win("LR", 0, 640, 1440))[0])).not.toMatch(/reverse roll/i);
  });

  it("leaves a missing size blank and says so", () => {
    const [i] = only(defaults, win("LR", 0, 0, 1440));
    expect(i.warnings.join()).toMatch(/no width/i);
    expect(field(i, "Width") ?? "").toBe("");
  });
});
