"use client";

import type { FloorKind } from "@/lib/covering";

const KINDS: Array<[FloorKind, string]> = [
  ["blinds", "Blinds"],
  ["drapery", "Drapery"],
  ["both", "Both"],
];

/** The first question about a floor. Everything else on its form follows from the answer. */
export function FloorKindPicker({ value, onPick }: { value: FloorKind | null; onPick: (kind: FloorKind) => void }) {
  return (
    <div>
      <div className="mb-1 text-sm font-medium">What&apos;s on this floor?</div>
      <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
        {KINDS.map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            onClick={() => kind !== value && onPick(kind)}
            aria-pressed={value === kind}
            className={`min-h-12 flex-1 text-sm font-semibold ${
              value === kind
                ? "bg-blue-600 text-white"
                : "bg-white text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {value === "both" && (
        <p className="mt-1 text-xs text-neutral-500">Each unit gets a + Blind and a + Drape button.</p>
      )}
    </div>
  );
}
