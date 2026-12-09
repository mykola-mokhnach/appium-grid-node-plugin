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

export interface SlotInfo {
  id: string;
  stereotype: Caps;
  session: SessionInfo | null;
}

export interface SessionInfo {
  sessionId: string;
  capabilities: Caps;
  start: string;
}

export type Availability = 'UP' | 'DRAINING' | 'DOWN';
