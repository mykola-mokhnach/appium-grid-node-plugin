interface SessionHolder {
  sessions?: Record<string, unknown>;
}

let driverRef: WeakRef<SessionHolder> | null = null;

/** Remembers the umbrella `AppiumDriver` (handed to plugin command hooks) to read its live session table */
export function captureDriver(driver: unknown): void {
  driverRef = new WeakRef(driver as SessionHolder);
}

/** Ids of sessions alive in Appium, or null if the session table is unavailable. Sends no commands. */
export function activeSessionIds(): Set<string> | null {
  const sessions = driverRef?.deref()?.sessions;
  return sessions && typeof sessions === 'object' ? new Set(Object.keys(sessions)) : null;
}
