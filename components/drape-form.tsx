"use client";

// Measuring a drape. Its own form, not the blind form with extras: deducts,
// chains, control side and panels don't exist on a drape, and stack and two
// heights don't exist on a blind. Mixing them on one screen is how wrong
// options get tapped (Mitch, 2026-12-21).
import { Keypad, usePrecision } from "@/components/keypad";
import { floorToEighth, formatFraction } from "@/lib/fractions";

export type DrapeField = "width" | "height" | "height_right" | "stack";

export interface DrapeValues {
  width: number;
  height: number;
  height_right: number | null;
  /** null = not picked yet; saving asks for it. */
  stacking: string | null;
  note: string;
}

const FIELDS: Array<[DrapeField, string]> = [
  ["width", "Width"],
  ["height", "Height L"],
  ["height_right", "Height R"],
  ["stack", "Stack"],
];

/** Values are the portal's own spelling. Off-centre is rare: set it on the portal sheet. */
const STACKS: Array<[string, string]> = [
  ["LEFT STACK", "Left"],
  ["CENTRE SPLIT", "Split"],
  ["RIGHT STACK", "Right"],
];
const OFF_CENTRE: [string, string] = ["OFF-CENTRE SPLIT", "Off-centre"];

const SEGMENTS = "flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700";

export function DrapeForm({
  values,
  field,
  heightCarried,
  draftSeq,
  onField,
  onChange,
}: {
  values: DrapeValues;
  field: DrapeField;
  /** The heights came from the last drape and have not been looked at. */
  heightCarried: boolean;
  /** Changes when a different drape is loaded, so the keypad starts fresh. */
  draftSeq: number;
  onField: (field: DrapeField) => void;
  onChange: (patch: Partial<DrapeValues>) => void;
}) {
  const [precision, setPrecision] = usePrecision();
  const stacks = values.stacking === OFF_CENTRE[0] ? [...STACKS, OFF_CENTRE] : STACKS;

  return (
    <>
      <div className={SEGMENTS}>
        {FIELDS.map(([key, label]) => {
          const v = key === "stack" ? null : values[key];
          const shown =
            key === "stack"
              ? stacks.find(([value]) => value === values.stacking)?.[1]
              : v && formatFraction(floorToEighth(v));
          const on = field === key;
          const carried = heightCarried && key !== "width" && !on && Boolean(v);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onField(key)}
              aria-pressed={on}
              className={`flex min-h-14 flex-1 flex-col items-center justify-center text-xs font-medium ${
                on ? "bg-blue-600 text-white" : "bg-white dark:bg-neutral-900"
              }`}
            >
              {label}
              <span
                className={`rounded px-1 font-mono text-base font-semibold ${
                  carried
                    ? "bg-amber-100 text-amber-900 dark:bg-amber-900/60 dark:text-amber-100"
                    : ""
                }`}
              >
                {shown || "–"}
              </span>
            </button>
          );
        })}
      </div>

      {heightCarried && field === "width" && values.height > 0 && (
        <div className="-my-1 rounded-lg border border-amber-400 bg-amber-50 px-2 py-1 text-[13px] leading-tight text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-200">
          Heights are the same as the last drape. Tap to change.
        </div>
      )}

      {/* Stack is a step like the sizes, because every drape needs one: as a
          row under the keypad it was off-screen until Save complained. */}
      {field === "stack" ? (
        <div className="flex flex-col gap-2">
          <div className="text-sm text-neutral-500">Where does the drape sit when it&apos;s open?</div>
          {stacks.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => onChange({ stacking: value })}
              aria-pressed={values.stacking === value}
              className={`min-h-16 rounded-lg text-lg font-semibold ${
                values.stacking === value ? "bg-blue-600 text-white" : "bg-neutral-100 dark:bg-neutral-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : (
        <Keypad
          key={`${draftSeq}-${field}`}
          valueSixteenths={values[field] ?? 0}
          onChange={(v) => onChange(field === "height_right" ? { height_right: v || null } : { [field]: v })}
          precision={precision}
          onPrecisionChange={setPrecision}
        />
      )}

      <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
        <label>
          <span className="mb-1 block text-xs text-neutral-500">Note</span>
          <textarea
            value={values.note}
            onChange={(e) => onChange({ note: e.target.value })}
            rows={2}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
      </div>
    </>
  );
}
