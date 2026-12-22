// Blinds or drapes: which one a floor is, which one a window is, and which of
// the floor's settings apply to it. The two are measured and ordered
// differently, so every screen asks here instead of guessing.
import { windowBlindCount } from "./export/shared";
import type { DraperySettings, FloorDefaults, PortalSpec, WindowRecord } from "./types";

export type FloorKind = "blinds" | "drapery" | "both";
type Product = PortalSpec["product"];

export const BLANK_DRAPERY: DraperySettings = { measure: null, mount: null, motorized: false, extra_note: "" };

export function blankFloorDefaults(): FloorDefaults {
  return {
    roll: false,
    drive: "R",
    tight: false,
    measure: null,
    extra_note: "",
    d_value: "1/2",
    color_codes: { mbed: "", liv: "", bed: "", kit: "", stu: "" },
  };
}

/** Floors from before the question was asked are blinds. */
export function floorKind(d?: Pick<FloorDefaults, "portal" | "mixed">): FloorKind {
  if (d?.mixed) return "both";
  return d?.portal?.product === "drapery" ? "drapery" : "blinds";
}

/**
 * Change what a floor is. Going to "both" keeps the old product as the answer
 * for windows that don't say, so nothing already measured changes type.
 */
export function setFloorKind(d: FloorDefaults, kind: FloorKind): FloorDefaults {
  const was = floorKind(d);
  if (kind === "both") {
    return {
      ...d,
      mixed: true,
      drapery:
        was === "drapery"
          ? {
              measure: d.measure ?? null,
              mount: d.mount === "inside" || d.mount === "outside" ? d.mount : null,
              motorized: d.motorized === true,
              extra_note: d.extra_note,
            }
          : (d.drapery ?? BLANK_DRAPERY),
      portal: { ...d.portal, product: d.portal?.product ?? "roller" },
    };
  }
  const own =
    was === "both" && kind === "drapery" && d.drapery
      ? { ...d.drapery, tight: d.drapery.measure === "tight" }
      : {};
  return {
    ...d,
    ...own,
    mixed: false,
    portal: { ...d.portal, product: kind === "drapery" ? "drapery" : "roller" },
  };
}

/**
 * Settings for a new floor, from the last floor of the SAME kind. Copying
 * whichever floor came last turned the Amenities blinds into drapery because
 * a drapery lobby was added before them (Arbour, 2026-12-21).
 */
export function startFloorDefaults(kind: FloorKind, previous: FloorDefaults[]): FloorDefaults {
  const newestFirst = [...previous].reverse();
  const from =
    newestFirst.find((d) => floorKind(d) === kind) ??
    (kind === "drapery" ? undefined : newestFirst.find((d) => floorKind(d) !== "drapery"));
  return setFloorKind(from ? { ...from } : blankFloorDefaults(), kind);
}

export function windowProduct(
  w: Pick<WindowRecord, "portal_override">,
  d?: Pick<FloorDefaults, "portal">
): Product {
  return w.portal_override?.product ?? d?.portal?.product ?? "roller";
}

export function isDrape(w: Pick<WindowRecord, "portal_override">, d?: Pick<FloorDefaults, "portal">): boolean {
  return windowProduct(w, d) === "drapery";
}

/** The floor settings one window inherits: drapes on a mixed floor have their own. */
export function windowDefaults<D extends Partial<FloorDefaults>>(d: D, w: Pick<WindowRecord, "portal_override">): D {
  if (!d.mixed || !isDrape(w, d)) return d;
  const own = d.drapery ?? BLANK_DRAPERY;
  return { ...d, ...own, tight: own.measure === "tight" };
}

export interface CoverCount {
  blinds: number;
  drapes: number;
}

export function countCovers(windows: WindowRecord[], d?: Pick<FloorDefaults, "portal">): CoverCount {
  const n = { blinds: 0, drapes: 0 };
  for (const w of windows) n[isDrape(w, d) ? "drapes" : "blinds"] += windowBlindCount(w);
  return n;
}

/** "4 blinds", "3 drapes", "4 blinds · 3 drapes"; an empty floor says its own word. */
export function coverLabel({ blinds, drapes }: CoverCount, kind: FloorKind = "blinds"): string {
  const say = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (blinds === 0 && drapes === 0) return say(0, kind === "drapery" ? "drape" : "blind");
  return [blinds > 0 && say(blinds, "blind"), drapes > 0 && say(drapes, "drape")].filter(Boolean).join(" · ");
}
