"use client";

import { effectiveMeasure, effectiveMount, normalizeColorCodes } from "@/lib/export/shared";
import { BLANK_DRAPERY, floorKind } from "@/lib/covering";
import type { DraperySettings, FloorDefaults, MeasureType, MountType } from "@/lib/types";

interface FloorDefaultsFormProps {
  value: FloorDefaults;
  onChange: (value: FloorDefaults) => void;
}

const COLOR_KEYS = ["mbed", "liv", "bed", "kit", "stu"] as const;

/** Keyed to Mike's own room designations, which the factory returns labelled the same way. */
const COLOR_LABELS: Record<(typeof COLOR_KEYS)[number], string> = {
  mbed: "MBED (master bedroom, blank = same as BED)",
  liv: "LIV (living room)",
  bed: "BED (bedroom)",
  kit: "KIT (kitchen)",
  stu: "STU (studio / bachelor)",
};

/**
 * Shared per-floor defaults editor — used by the new job wizard, the project
 * hub's "+ Add floor", and the floor view's defaults bar (see spec). What the
 * floor has (components/floor-kind-picker.tsx) decides which options show: a
 * drapery floor never offers roll, drive, chain or deduct.
 */
export function FloorDefaultsForm({ value, onChange }: FloorDefaultsFormProps) {
  const kind = floorKind(value);
  if (kind === "drapery") {
    return (
      <DraperyFields
        value={{
          measure: effectiveMeasure(value),
          mount: effectiveMount(value),
          motorized: value.motorized === true,
          extra_note: value.extra_note,
        }}
        onChange={(d) => onChange({ ...value, ...d, tight: d.measure === "tight" })}
      />
    );
  }
  if (kind === "blinds") return <BlindFields value={value} onChange={onChange} />;
  return (
    <div className="flex flex-col gap-6">
      <section>
        <h3 className="mb-3 font-semibold">Blinds</h3>
        <BlindFields value={value} onChange={onChange} />
      </section>
      <section className="border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <h3 className="mb-3 font-semibold">Drapes</h3>
        <DraperyFields value={value.drapery ?? BLANK_DRAPERY} onChange={(drapery) => onChange({ ...value, drapery })} />
      </section>
    </div>
  );
}

function Segmented<T extends string | null>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <div className="mb-1 text-sm text-neutral-500">{label}</div>
      <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
        {options.map(([v, text]) => (
          <button
            key={text}
            type="button"
            onClick={() => onChange(v)}
            aria-pressed={value === v}
            className={`min-h-11 flex-1 text-sm font-medium ${
              value === v
                ? "bg-blue-600 text-white"
                : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function DraperyFields({ value, onChange }: { value: DraperySettings; onChange: (value: DraperySettings) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <Segmented<MeasureType>
        label="Measure (tight or finished size)"
        value={value.measure}
        options={[[null, "Not noted"], ["tight", "Tight"], ["finished", "Finished"]]}
        onChange={(measure) => onChange({ ...value, measure })}
      />
      <Segmented<MountType>
        label="Mount (where the drape sits)"
        value={value.mount}
        options={[[null, "Not noted"], ["inside", "Inside"], ["outside", "Outside"]]}
        onChange={(mount) => onChange({ ...value, mount })}
      />
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={value.motorized}
          onChange={(e) => onChange({ ...value, motorized: e.target.checked })}
          className="h-5 w-5"
        />
        <span className="text-sm">Motorized</span>
      </label>
      <div>
        <div className="mb-1 text-sm text-neutral-500">Extra note (applied to every drape)</div>
        <textarea
          value={value.extra_note}
          onChange={(e) => onChange({ ...value, extra_note: e.target.value })}
          aria-label="Extra note, applied to every drape"
          rows={2}
          className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
      </div>
      <p className="text-xs text-neutral-500">Fabric, header, lining and track are on the portal sheet.</p>
    </div>
  );
}

function BlindFields({ value, onChange }: FloorDefaultsFormProps) {
  function patch(partial: Partial<FloorDefaults>) {
    onChange({ ...value, ...partial });
  }

  // Read and write through the normalizer: a row written by a phone on the
  // pre-rename bundle carries { kitchen, studio } — without this its codes
  // render as blank (and React flips the input uncontrolled), and each save
  // would let the two key sets accumulate side by side instead of converging.
  const codes = normalizeColorCodes(value.color_codes);

  function patchColor(key: (typeof COLOR_KEYS)[number], v: string) {
    onChange({ ...value, color_codes: { ...codes, [key]: v } });
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={value.roll}
          onChange={(e) => patch({ roll: e.target.checked })}
          className="h-5 w-5"
        />
        <span className="text-sm">
          Reverse roll <span className="text-neutral-500">(exports &quot;Rev&quot;)</span>
        </span>
      </label>

      <div>
        <div className="mb-1 text-sm text-neutral-500">Drive / control default</div>
        <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
          {(["L", "R"] as const).map((side) => (
            <button
              key={side}
              type="button"
              onClick={() => patch({ drive: side })}
              aria-pressed={value.drive === side}
              className={`min-h-11 flex-1 text-sm font-medium ${
                value.drive === side
                  ? "bg-blue-600 text-white"
                  : "bg-white text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
              }`}
            >
              {side === "L" ? "Left" : "Right"}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 text-sm text-neutral-500">Measure (tight or finished size)</div>
        <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
          {(
            [
              [null, "Not noted"],
              ["tight", "Tight"],
              ["finished", "Finished"],
            ] as Array<[MeasureType, string]>
          ).map(([measure, label]) => {
            const current = effectiveMeasure(value);
            return (
              <button
                key={label}
                type="button"
                onClick={() =>
                  // The legacy boolean stays in sync so a phone on an older
                  // bundle still reads tight floors correctly, and the legacy
                  // combined value is cleared: "inside_tight" used to carry
                  // the tight meaning, and leaving it set would re-apply it.
                  patch({
                    measure,
                    tight: measure === "tight",
                    mount: value.mount === "inside_tight" ? null : value.mount,
                  })
                }
                aria-pressed={current === measure}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  current === measure
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="mb-1 text-sm text-neutral-500">Mount (where the blind sits)</div>
        <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
          {(
            [
              [null, "Not noted"],
              ["inside", "Inside"],
              ["outside", "Outside"],
            ] as Array<[MountType, string]>
          ).map(([mount, label]) => {
            const current = effectiveMount(value);
            return (
              <button
                key={label}
                type="button"
                onClick={() => patch({ mount })}
                aria-pressed={current === mount}
                className={`min-h-11 flex-1 text-sm font-medium ${
                  current === mount
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={value.motorized === true}
          onChange={(e) => patch({ motorized: e.target.checked })}
          className="h-5 w-5"
        />
        <span className="text-sm">
          Motorized <span className="text-neutral-500">(whole floor; override per window)</span>
        </span>
      </label>

      <div>
        <div className="mb-1 text-sm text-neutral-500">
          Chain type <span className="text-neutral-500">(optional)</span>
        </div>
        <input
          type="text"
          value={value.chain_type ?? ""}
          aria-label="Chain type"
          onChange={(e) => patch({ chain_type: e.target.value })}
          placeholder="e.g. Metal"
          className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
      </div>

      <div>
        <div className="mb-1 text-sm text-neutral-500">Extra note (applied to every blind)</div>
        <textarea
          value={value.extra_note}
          onChange={(e) => patch({ extra_note: e.target.value })}
          aria-label="Extra note, applied to every blind"
          placeholder="e.g. DRILL HOLES IN FASCIA"
          rows={2}
          className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
      </div>

      <label className="block">
        <div className="mb-1 text-sm text-neutral-500">Deduct amount (inches)</div>
        <input
          type="text"
          value={value.d_value}
          onChange={(e) => patch({ d_value: e.target.value })}
          className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
      </label>

      <details className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
        <summary className="cursor-pointer text-sm text-neutral-500">
          Fabric color codes (optional)
        </summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {COLOR_KEYS.map((key) => (
            <div key={key}>
              <div className="mb-1 text-xs text-neutral-500">{COLOR_LABELS[key]}</div>
              <input
                type="text"
                value={codes[key]}
                aria-label={`Fabric code, ${COLOR_LABELS[key]}`}
                onChange={(e) => patchColor(key, e.target.value)}
                className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
              />
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
