// What each list screen last showed, kept in memory for the life of the tab.
//
// Every screen loads its data from IndexedDB after it mounts, so coming BACK
// to one — floor, then a unit, then Back — drew "Loading…" first and the
// real screen a moment later. Two costs on site: a flash on every Back, and
// the page reopened at the top, because there was nothing tall enough to
// scroll to when the browser tried to put you back where you were (measured
// 2026-11-23: a floor scrolled 326px down came back at 0). On a long floor
// that is a scroll hunt after every single unit.
//
// A screen that remembers what it showed draws that at once and then loads
// the truth as before, so anything changed in between corrects itself a
// beat later. Memory only, never storage: it is a picture of the last visit,
// not a second copy of the data, and a reload starts clean.
const screens = new Map<string, unknown>();

export function recallScreen<T>(key: string): T | undefined {
  return screens.get(key) as T | undefined;
}

export function rememberScreen<T>(key: string, value: T): void {
  screens.set(key, value);
}

/** For tests. */
export function forgetScreens(): void {
  screens.clear();
}
