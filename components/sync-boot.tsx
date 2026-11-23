"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Starts background sync on every crew screen.
 *
 * The sync loop used to start only when something rendered the sync chip —
 * the home screen or Settings. A phone that came back straight onto a floor
 * or a unit (iOS reloads the page it was on after the app has been in the
 * background a while) never started it: nothing was pulled, and edits went up
 * only at the few places that force a sync. "The devices aren't syncing…
 * quitting and reopening fixes it" (Mitch, 2026-10-19) is this — reopening
 * lands on the home screen, which started the loop.
 *
 * Loaded with a dynamic import after first paint so the sync code (and the
 * Supabase client with it) stays off the critical path of every screen, and
 * skipped on the PM's share page, which is not a crew session at all.
 */
export function SyncBoot() {
  const pathname = usePathname();
  const isPm = pathname?.startsWith("/pm/") ?? false;

  useEffect(() => {
    if (isPm) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      import("@/lib/sync")
        .then((mod) => {
          if (!cancelled) mod.start();
        })
        .catch(() => {
          // No sync module in this build — the app is local-only.
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isPm]);

  return null;
}
