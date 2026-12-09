/** W3C capabilities as a plain map. */
export type Caps = Record<string, unknown>;

/** Resolved plugin configuration */
export interface GridNodeConfig {
  hubUrl: string;
  nodeUri: string;
  stereotypes: Caps[];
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
}

/** A session occupying a slot. */
export interface SessionInfo {
  sessionId: string;
  capabilities: Caps;
  start: string;
}

/** Node availability as understood by the Grid. */
export type Availability = 'UP' | 'DRAINING' | 'DOWN';
