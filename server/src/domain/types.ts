// The shapes the schedule and commute logic work with. Storage (adapters/db.ts) and the API (api.ts) convert to and from these.

export interface Shift { start?: string; end?: string } // no start = day off
export interface LatLng { lat: number; lng: number }

export interface GoOption {
  stop: string; // boarding stop id (9 digits)
  routes: string[]; // empty = any route
  walk: number; // minutes home → stop
  ride: number; // minutes on the bus (guess; measured values replace it, see learn.ts)
  walkAfter: number; // minutes alighting stop → work
  dest?: string; // alighting stop id; without it the ride can't be measured
  name: string;
  early?: number; // measured: minutes to leave earlier because buses beat their prediction
  guessRide?: number; // set when a measured ride replaced the guess
}
export interface BackOption { stop: string; routes: string[]; walk: number; name: string }
export interface Commute { margin: number; go: GoOption[]; back: BackOption[] }

export interface Settings {
  shifts: Record<string, Shift>;
  days: Record<string, string>; // date → shift code
  team: Record<string, Record<string, string>>; // date → coworker name → shift code (their uploaded roster, private to them)
  friends?: string[]; // coworkers picked to follow ("같이 볼 동료"), matched against team names; see team.ts friendsOn
  wake: boolean; // wake-up alarm on/off (leave-home alerts are separate)
  before: number; // wake-up alarm, minutes before the shift starts
  recheck: number; // "didn't fall back asleep?" check, minutes after the first dismissal (0 = off)
  commute: Commute | null;
  home: LatLng | null;
  work: LatLng | null;
}

export interface Account {
  id: string;
  name: string;
  calKey: string; // calendar feed (meant to be shared)
  busKey: string; // live bus page: shows the home stop, so not the shared calendar key
  offKey: string; // dismiss links (these pass through Bark's server, so a separate secret)
  barkKey: string | null;
  pushToken: string | null;
  created: number;
  settings: Settings;
}

export interface Arrival { route: string; mins: number; remain?: number; vh?: string | number }
export type GetArrivals = (stop: string) => Promise<Arrival[]>;

// what to tell the user; notify.ts turns it into a Bark or app push
export interface Notice {
  title: string;
  body: string;
  url?: string;
  kind: "alarm" | "urgent" | "info"; // alarm: escalating wake-up, urgent: rings through silent mode, info: time-sensitive banner
  loudness?: number; // alarm only, 1-10
  group: "alarm" | "bus" | "roster";
}
export type Push = (n: Notice) => Promise<void>;

// key-value view of short-lived per-user state (dismissals, alerts already sent)
export interface StateStore {
  get(key: string, type?: "json"): Promise<any>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<unknown>;
}
