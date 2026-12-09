/** W3C capabilities as a plain map. */
export type Caps = Record<string, unknown>;

/** Resolved plugin configuration */
export interface GridNodeConfig {
  hubUrl: string;
  /** Host of the Grid event bus (the hub host unless the bus runs separately) */
  eventBusHost: string;
  /** Client-facing Grid URL, used to rewrite `webSocketUrl` so BiDi goes through the Grid */
  gridUrl: string;
  nodeUri: string;
  stereotypes: Caps[];
  /** JSON file with the stereotypes, re-read while running so slots can change dynamically */
  stereotypesFile?: string;
  heartbeatPeriodSec: number;
  secret: string;
  publishPort: number;
  subscribePort: number;
}

/** A Grid slot: one stereotype that can host at most one session. */
export interface SlotInfo {
  id: string;
  stereotype: Caps;
  session: SessionInfo | null;
  /** Removed from the stereotypes while busy; dropped once its session ends */
  retired?: boolean;
}

/** A session occupying a slot. */
export interface SessionInfo {
  sessionId: string;
  capabilities: Caps;
  start: string;
  /** Path (+query) of the session's BiDi endpoint on the local Appium server */
  bidiPath?: string;
}

/** Node availability as understood by the Grid. */
export type Availability = 'UP' | 'DRAINING' | 'DOWN';

/** Minimal view of the local Appium server the node delegates to */
export interface AppiumClient {
  /** Creates a session; returns Appium's raw HTTP status and response body */
  createSession(caps: Caps): Promise<{status: number; body: string}>;
  /** Returns the subset of the given session ids that are still active in Appium */
  filterActive(ids: string[]): Promise<Set<string>>;
  /** Deletes the session in Appium */
  deleteSession(id: string): Promise<void>;
}
