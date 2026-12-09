interface SessionHolder {
  sessions?: Record<string, unknown>;
}

let driverRef: WeakRef<SessionHolder> | null = null;

/** Remembers the umbrella `AppiumDriver` (handed to plugin command hooks) to read its live session table */
export function captureDriver(driver: unknown): void {
  driverRef = new WeakRef(driver as SessionHolder);
}

/** Ids of sessions currently alive in Appium; no commands are sent, so idle timers are not reset */
export function activeSessionIds(): Set<string> {
  return new Set(Object.keys(driverRef?.deref()?.sessions ?? {}));
}
