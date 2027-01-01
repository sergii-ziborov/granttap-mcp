import { readPhoneLastSeenAt } from "../pairing/presence";

/** A phone on the screen asks every 30 seconds: three questions missed mean the app is closed. */
export const ASKING_AWAKE_MS = 90_000;
/** An earlier app says nothing while it only shows chats, so its silence means little for an hour. */
export const WAITING_AWAKE_MS = 60 * 60_000;
/** Then the phone is looked for: five times every 30 seconds, ten times every five minutes, and no more. */
export const LOOKS = [{ times: 5, everyMs: 30_000 }, { times: 10, everyMs: 5 * 60_000 }] as const;

export type WatchState = { phase: "awake" } | { phase: "looking"; look: number } | { phase: "quiet" };

/** What a computer owes phones last heard from until `awakeUntil`. `look` counts from one. */
export function watchState(awakeUntil: number, now: number): WatchState {
  let passed = now - awakeUntil, before = 0;
  if (passed < 0) return { phase: "awake" };
  for (const { times, everyMs } of LOOKS) {
    if (passed < times * everyMs) return { phase: "looking", look: before + Math.floor(passed / everyMs) + 1 };
    passed -= times * everyMs;
    before += times;
  }
  return { phase: "quiet" };
}

/**
 * Whether any phone is there to read what this computer reports.
 *
 * Reports used to go to the relay around the clock for a phone nobody was holding. Now a computer whose phones
 * have closed the app looks for them a limited number of times and then says nothing: its socket stays open and
 * silent, and the first message from any phone brings everything back. Approvals, questions, answers and
 * receipts never wait for this, and agents, queues, automations and limits go on by themselves.
 */
export class PhoneWatch {
  private readonly phones = new Map<string, { at: number; asks: boolean }>();
  private readonly listeners = new Set<() => void>();
  private readonly startedAt: number;

  constructor(private readonly now: () => number = Date.now,
    private readonly lastSeenAt: () => number | null = readPhoneLastSeenAt) { this.startedAt = now(); }

  private earlier?: number;
  private probeFrom?: number;

  private awakeUntil(): number {
    // A computer that has just started looks for its phones once more; one seen shortly before may be an earlier app.
    if (this.earlier === undefined) {
      const seen = this.lastSeenAt();
      this.earlier = Math.max(this.startedAt + ASKING_AWAKE_MS, (seen ?? 0) + WAITING_AWAKE_MS);
      this.earlier = Math.min(this.earlier, this.startedAt + WAITING_AWAKE_MS);
    }
    // Once a phone has spoken to this process, what is known of the time before no longer matters.
    if (!this.phones.size) return this.earlier;
    return Math.max(...[...this.phones.values()].map(({ at, asks }) => at + (asks ? ASKING_AWAKE_MS : WAITING_AWAKE_MS)));
  }

  state(): WatchState {
    const now = this.now();
    const regular = watchState(this.awakeUntil(), now);
    if (regular.phase !== "quiet" || this.probeFrom === undefined) return regular;
    const since = now - this.probeFrom;
    const fast = LOOKS[0];
    if (since < 0 || since >= fast.times * fast.everyMs) {
      this.probeFrom = undefined;
      return regular;
    }
    return { phase: "looking", look: 1 + Math.floor(since / fast.everyMs) };
  }

  /** The directory saw a signed lookup. Only a real phone message can resume live reporting. */
  addressRequested(): void {
    if (this.state().phase === "quiet") this.probeFrom = this.now();
  }

  /** No phone is known to be reading: nothing replaceable is worth sending or building. */
  get away(): boolean { return this.state().phase !== "awake"; }

  /** A phone spoke. `asks` when the message shows an app that asks for what it needs by itself. */
  heard(phone: string, asks: boolean): void {
    const wasAway = this.away;
    this.probeFrom = undefined;
    this.phones.set(phone, { at: this.now(), asks: asks || this.phones.get(phone)?.asks === true });
    if (this.phones.size > 32) this.phones.delete(this.phones.keys().next().value!);
    if (wasAway) for (const listener of this.listeners) { try { listener(); } catch { /* one loop never holds another */ } }
  }

  /** Called when a phone is back after an absence. */
  onReturn(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

/** The one watch of this process: every loop that serves phones keeps the same time. */
export const phoneWatch = new PhoneWatch();

/** One heartbeat for each look, and every one while a phone is there. */
export function heartbeatGate(watch: Pick<PhoneWatch, "state"> = phoneWatch): () => boolean {
  let looked = 0;
  return () => {
    const state = watch.state();
    if (state.phase !== "looking") { looked = 0; return state.phase === "awake"; }
    if (state.look === looked) return false;
    looked = state.look;
    return true;
  };
}

/** Without a phone the chat list is only for this computer: often while an agent works, seldom otherwise. */
export const WORKING_CATALOG_MS = 60_000;
export const RESTING_CATALOG_MS = 5 * 60_000;

export function catalogDue(input: { away: boolean; working: boolean; lastAt: number; now: number }): boolean {
  if (!input.away) return true;
  const age = input.now - input.lastAt;
  return age < 0 || age >= (input.working ? WORKING_CATALOG_MS : RESTING_CATALOG_MS);
}
