"use client";

import Link from "next/link";
import { Icon } from "@/components/icon";
import { Sheet } from "@/components/sheet";
import { WELCOME_DISMISSED_KEY } from "@/lib/guide";
import { writePref } from "@/lib/local-pref";

/**
 * First-run welcome: what the app is for, in three lines, and the way into
 * the tour (2026-10-08: "for a new user, a popup appears with a button to the
 * guide"). Shown by the dashboard only on a phone that holds nothing but the
 * sample job, and only until it is answered once, by any button.
 */
export function WelcomeSheet({ onClose }: { onClose: () => void }) {
  const dismiss = () => {
    writePref(WELCOME_DISMISSED_KEY, "1");
    onClose();
  };

  return (
    <Sheet
      labelledBy="welcome-title"
      onClose={dismiss}
      className="max-w-md gap-4 rounded-2xl bg-white p-5 dark:bg-neutral-900"
    >
        <div>
          <h2 id="welcome-title" className="text-2xl font-semibold">
            Welcome to Measure
          </h2>
          <p className="mt-1 text-sm text-neutral-500">Blinds and drapes, from the first measurement to the last install.</p>
        </div>
        <ul className="flex flex-col gap-3 text-base">
          <li className="flex items-start gap-3">
            <Icon name="ruler" size={22} className="mt-0.5 shrink-0 text-blue-600" />
            <span>Measure every window on your phone. It works with no signal.</span>
          </li>
          <li className="flex items-start gap-3">
            <Icon name="file" size={22} className="mt-0.5 shrink-0 text-blue-600" />
            <span>Send the factory its spreadsheet straight from the floor.</span>
          </li>
          <li className="flex items-start gap-3">
            <Icon name="check-circle" size={22} className="mt-0.5 shrink-0 text-blue-600" />
            <span>Track installs unit by unit, with the whole crew.</span>
          </li>
        </ul>
        <div className="flex flex-col gap-2">
          <Link
            href="/help/tour"
            onClick={dismiss}
            className="flex min-h-14 items-center justify-center gap-2 rounded-xl bg-blue-600 text-base font-semibold text-white active:bg-blue-700"
          >
            Take the 5-minute tour
          </Link>
          <Link
            href="/project/demo-project-0001"
            onClick={dismiss}
            className="flex min-h-12 items-center justify-center rounded-xl border border-neutral-300 font-semibold active:bg-neutral-100 dark:border-neutral-700 dark:active:bg-neutral-800"
          >
            Look around the sample job
          </Link>
          <button type="button" onClick={dismiss} className="min-h-11 text-sm font-medium text-neutral-500">
            Not now
          </button>
        </div>
        <p className="flex items-start justify-center gap-1.5 text-xs text-neutral-500">
          <Icon name="help" size={14} className="mt-px shrink-0" />
          <span>
            The guide is always one tap away: <b>Guide</b>, at the top of the home screen.
          </span>
        </p>
    </Sheet>
  );
}
