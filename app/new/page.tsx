"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createFloor, createProject } from "@/lib/db";
import type { BuildingType, FloorDefaults } from "@/lib/types";
import { TagChipEditor } from "@/components/tag-chip-editor";
import { FloorDefaultsForm } from "@/components/floor-defaults-form";
import { FloorKindPicker } from "@/components/floor-kind-picker";
import { floorKind, startFloorDefaults } from "@/lib/covering";
import { BottomBar } from "@/components/bottom-bar";
import { BackHistoryButton } from "@/components/back-button";
import { floorSettingParts } from "@/lib/floor-summary";

// Mike's own designations, which the factory processes and returns labelled
// the same way. STU covers a studio/bachelor unit.
const RESIDENTIAL_CHIPS = ["LR", "BR", "MBR", "K", "STU", "Den", "Bath"];
const COMMERCIAL_CHIPS = ["Office", "Boardroom", "Reception", "Kitchen", "Corridor"];

interface DraftFloor {
  key: string;
  label: string;
  /** null until "What's on this floor?" is answered. */
  defaults: FloorDefaults | null;
}

export default function NewJobPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [buildingType, setBuildingType] = useState<BuildingType>("residential");
  const [chips, setChips] = useState<string[]>(RESIDENTIAL_CHIPS);
  const [chipsTouched, setChipsTouched] = useState(false);
  const [floors, setFloors] = useState<DraftFloor[]>([
    { key: crypto.randomUUID(), label: "", defaults: null },
  ]);
  const [saving, setSaving] = useState(false);
  const [editingTags, setEditingTags] = useState(false);
  /** Floors whose settings are unfolded, by draft key. */
  const [settingsOpen, setSettingsOpen] = useState<Set<string>>(() => new Set());

  function toggleSettings(key: string) {
    setSettingsOpen((open) => {
      const next = new Set(open);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectBuildingType(type: BuildingType) {
    setBuildingType(type);
    if (!chipsTouched) {
      setChips(type === "residential" ? RESIDENTIAL_CHIPS : COMMERCIAL_CHIPS);
    }
  }

  function addFloor() {
    // Floors of one building almost always share roll, drive, measure, mount
    // and fabric codes — start the new one from the last one instead of
    // making a ten-floor tower cost ten copies of the same form.
    setFloors((fs) => [
      ...fs,
      {
        key: crypto.randomUUID(),
        label: "",
        defaults: null,
      },
    ]);
  }
  function updateFloor(key: string, patch: Partial<DraftFloor>) {
    setFloors((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  }
  function removeFloor(key: string) {
    setFloors((fs) => fs.filter((f) => f.key !== key));
  }

  const canSave =
    name.trim().length > 0 && floors.length > 0 && floors.every((f) => f.label.trim().length > 0 && f.defaults);

  async function handleSave() {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      const project = await createProject({
        name: name.trim(),
        address: address.trim(),
        building_type: buildingType,
        tag_chips: chips,
      });
      for (const f of floors) {
        if (f.defaults) await createFloor({ project_id: project.id, label: f.label.trim(), defaults: f.defaults });
      }
      router.push(`/project/${project.id}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="flex flex-1 flex-col gap-6 p-4 pb-0">
      <header className="flex items-center gap-3">
        <BackHistoryButton />
        <h1 className="text-xl font-semibold">New job</h1>
      </header>

      <div className="flex flex-col gap-4">
        <div>
          <label className="mb-1 block text-sm text-neutral-500">Name</label>
          <input
            aria-label="Job name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Lakeside Towers, Phase 2"
            className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm text-neutral-500">Address</label>
          <input
            aria-label="Address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="100 Main St, Toronto"
            className="min-h-12 w-full rounded-lg border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
          />
        </div>

        <div>
          <div className="mb-1 text-sm text-neutral-500">Building type</div>
          <div className="flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
            {(["residential", "commercial"] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => selectBuildingType(type)}
                aria-pressed={buildingType === type}
                className={`min-h-12 flex-1 px-2 text-sm font-medium ${
                  buildingType === type
                    ? "bg-blue-600 text-white"
                    : "bg-white text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
                }`}
              >
                {type === "residential" ? "Multi-unit residential" : "Office / commercial"}
              </button>
            ))}
          </div>
        </div>

        {/* Folded: the building type already picks a sensible set, so most
            jobs never touch this. Open it to add Den, Bath and the like. */}
        {editingTags ? (
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm text-neutral-500">Room tags</span>
              <button type="button" onClick={() => setEditingTags(false)} className="min-h-11 px-2 text-sm text-blue-600">
                Done
              </button>
            </div>
            <TagChipEditor
              chips={chips}
              onChange={(c) => {
                setChips(c);
                setChipsTouched(true);
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setEditingTags(true)}
            className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-neutral-300 px-3 text-left text-sm dark:border-neutral-700"
          >
            <span className="shrink-0 text-neutral-500">Room tags</span>
            <span className="min-w-0 flex-1 truncate">{chips.join("  ") || "none"}</span>
            <span className="shrink-0 text-blue-600">Change</span>
          </button>
        )}
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-500">Floors / batches</h2>
          <button
            type="button"
            onClick={addFloor}
            className="min-h-11 rounded-lg bg-neutral-100 px-3 text-sm font-medium dark:bg-neutral-800"
          >
            + Add floor
          </button>
        </div>

        {floors.map((f, i) => (
          <div key={f.key} className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="mb-3 flex items-center gap-2">
              <input
                aria-label={`Floor ${i + 1} name`}
                value={f.label}
                onChange={(e) => updateFloor(f.key, { label: e.target.value })}
                placeholder={`Level 4 or Batch ${i + 1}`}
                className="min-h-11 flex-1 rounded-lg border border-neutral-300 px-3 font-medium dark:border-neutral-700 dark:bg-neutral-900"
              />
              {floors.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeFloor(f.key)}
                  className="min-h-11 min-w-11 text-sm text-red-600"
                >
                  Remove
                </button>
              )}
            </div>
            {/* A dozen settings, folded to the one line that says what they
                are. The form used to open with all of them, before anyone
                had measured anything (2026-10-08). Measure and mount say
                "not noted" out loud while folded — they're the two that cost
                money when nobody picks them. */}
            <FloorKindPicker
              value={f.defaults && floorKind(f.defaults)}
              onPick={(kind) =>
                updateFloor(f.key, {
                  // The floors above this one, nearest last.
                  defaults: startFloorDefaults(kind, floors.slice(0, i).flatMap((x) => x.defaults ?? [])),
                })
              }
            />
            {f.defaults && <div className="h-3" />}
            {!f.defaults ? null : settingsOpen.has(f.key) ? (
              <>
                <FloorDefaultsForm value={f.defaults} onChange={(defaults) => updateFloor(f.key, { defaults })} />
                <button
                  type="button"
                  onClick={() => toggleSettings(f.key)}
                  className="mt-3 min-h-11 w-full rounded-lg bg-neutral-100 text-sm font-medium dark:bg-neutral-800"
                >
                  Done with floor settings
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => toggleSettings(f.key)}
                aria-expanded={false}
                className="flex w-full items-start gap-3 rounded-lg bg-neutral-50 p-3 text-left text-sm dark:bg-neutral-900"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-neutral-500">Floor settings</span>
                  <span className="mt-0.5 block">{floorSettingParts(f.defaults, { showUnset: true }).join(" · ")}</span>
                </span>
                <span className="shrink-0 pt-3 text-blue-600">Change ▾</span>
              </button>
            )}
          </div>
        ))}
      </div>

      <BottomBar>
        {!canSave && (
          <p className="w-full text-center text-sm text-neutral-600 dark:text-neutral-300">
            Name the job, then name each floor and pick what&apos;s on it.
          </p>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={!canSave || saving}
          className="min-h-14 w-full rounded-xl bg-blue-600 text-base font-semibold text-white disabled:opacity-50"
        >
          {saving ? "Creating…" : "Create job"}
        </button>
      </BottomBar>
    </main>
  );
}
