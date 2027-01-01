type SourceObservation<T> = { fingerprint: string; reusable?: (value: T) => boolean };
const MAX_WAIT_MS = 6 * 3_600_000;
/** Background analysis rests thirty times as long as it took: about three percent of one processor core. */
const REST_PER_WORK = 30;
type Family = { key: string; until: number; losses: number };
/** Serializes expensive repository analysis without blocking Mesh snapshots. */
export class RepositoryGraphJobs<T> {
  private readonly entries = new Map<string, {
    value?: T;
    retryAt: number;
    pending: boolean;
    listeners: Array<(value: T | undefined) => void>;
    sourceFingerprint?: string;
    losses?: number;
  }>();
  private readonly queue: Array<{
    key: string; run: () => Promise<T | undefined>; priority: number;
  }> = [];
  private running = false;
  /** The last finished job of every repository, whatever its revision was. */
  private readonly families = new Map<string, Family>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly successMs = 120_000,
    private readonly failureMs = 300_000,
    private readonly capacity = 32,
    private readonly storage?: {read(key:string):{value:T;savedAt:number;sourceFingerprint?:string}|undefined;
      write(key:string,value:T,sourceFingerprint?:string):void},
    /** The answer of a job that could not be finished: each one in a row doubles the wait, up to six hours. */
    private readonly unfinished: (value: T) => boolean = () => false,
    /** Keys that stand for revisions of one repository: a commit does not make its analysis due again. */
    private readonly family: (key: string) => string = key => key,
  ) {}

  read(key: string, run: () => Promise<T | undefined>, priority = 0, force = false,
    source?: SourceObservation<T>): T | undefined {
    if (!this.entries.has(key)) {
      const saved = this.storage?.read(key);
      if (saved) this.entries.set(key, {value:saved.value,retryAt:saved.savedAt+this.successMs,
        pending:false,listeners:[],sourceFingerprint:saved.sourceFingerprint});
    }
    const previous = this.entries.get(key);
    if (previous?.pending) return previous.value;
    if (previous && !force && this.now() < previous.retryAt) return previous.value;
    if (!force && source && previous?.value !== undefined
      && previous.sourceFingerprint === source.fingerprint && source.reusable?.(previous.value) !== false) {
      return previous.value;
    }
    const rest = this.families.get(this.family(key));
    if (!force && rest && this.now() < rest.until) return previous?.value ?? this.entries.get(rest.key)?.value;
    if (!this.admit(priority)) return previous?.value;
    if (!previous && this.entries.size >= this.capacity * 2) {
      const oldest = [...this.entries].find(([, entry]) => !entry.pending)?.[0];
      if (oldest) this.entries.delete(oldest);
      else if (priority !== Number.MAX_SAFE_INTEGER) return undefined;
    }
    this.entries.set(key, { value: previous?.value, retryAt: 0, pending: true, listeners: [],
      sourceFingerprint: source?.fingerprint, losses: previous?.losses ?? rest?.losses });
    const admitted = this.entries.get(key);
    const before = this.queue.findIndex((job) => job.priority < priority);
    const observedRun = async () => {
      const value = await run();
      if (value !== undefined && source?.reusable?.(value) === false && this.entries.get(key) === admitted) {
        admitted!.sourceFingerprint = undefined;
      }
      return value;
    };
    this.queue.splice(before < 0 ? this.queue.length : before, 0, { key, run: observedRun, priority });
    void this.drain();
    return previous?.value;
  }

  /** A requested build joins the same revision's automatic job and raises its queue priority. */
  refresh(key: string, run: () => Promise<T | undefined>, priority = Number.MAX_SAFE_INTEGER,
    source?: SourceObservation<T>): Promise<T | undefined> {
    if (!this.entries.get(key)?.pending) this.read(key, run, priority, true, source);
    const entry = this.entries.get(key);
    if (!entry?.pending) return Promise.resolve(undefined);
    const index = this.queue.findIndex(job => job.key === key);
    if (index >= 0) {
      const job = this.queue.splice(index, 1)[0]!;
      job.priority = Math.max(priority, job.priority);
      const before = this.queue.findIndex(other => other.priority < job.priority);
      this.queue.splice(before < 0 ? this.queue.length : before, 0, job);
    }
    return new Promise(resolve => entry.listeners.push(resolve));
  }

  /** Read a fresh in-memory result without starting or queueing an analysis. */
  cached(key: string): T | undefined {
    const entry = this.entries.get(key);
    return entry && this.now() < entry.retryAt ? entry.value : undefined;
  }

  private rest(key: string, until: number, losses: number): void {
    const family = this.family(key);
    this.families.delete(family);
    if (this.families.size >= this.capacity * 2) this.families.delete(this.families.keys().next().value!);
    this.families.set(family, { key, until, losses });
  }

  private admit(priority: number): boolean {
    // A person's build used to be refused once other builds filled the queue; its answer then
    // came back empty and the phone read that as an unbound repository.
    if (this.queue.length < this.capacity || priority === Number.MAX_SAFE_INTEGER) return true;
    const last = this.queue[this.queue.length - 1];
    if (!last || last.priority >= priority) return false;
    this.queue.pop();
    const entry = this.entries.get(last.key);
    if (entry) {
      entry.pending = false;
      entry.retryAt = this.now() + this.failureMs;
      for (const listener of entry.listeners) listener(undefined);
      entry.listeners = [];
    }
    return true;
  }

  /** An explicit refresh supersedes an older queued or running observation. */
  remember(key: string, value: T | undefined): void {
    for (let index = this.queue.length - 1; index >= 0; index--) {
      if (this.queue[index]!.key === key) this.queue.splice(index, 1);
    }
    if (!this.entries.has(key) && this.entries.size >= this.capacity * 2) {
      const oldest = [...this.entries].find(([, entry]) => !entry.pending)?.[0];
      if (!oldest) return;
      this.entries.delete(oldest);
    }
    for (const listener of this.entries.get(key)?.listeners ?? []) listener(value);
    if (value !== undefined) this.storage?.write(key, value);
    this.entries.set(key, { value, pending: false, listeners: [],
      retryAt: this.now() + (value === undefined ? this.failureMs : this.successMs) });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        const entry = this.entries.get(job.key);
        let value: T | undefined;
        const started = this.now();
        try { value = await job.run(); } catch { /* Retry after backoff. */ }
        if (this.entries.get(job.key) !== entry) continue;
        const losses = value !== undefined && this.unfinished(value) ? (entry?.losses ?? 0) + 1 : 0;
        if (value !== undefined && !losses) this.storage?.write(job.key, value, entry?.sourceFingerprint);
        const took = Math.max(0, this.now() - started);
        const wait = losses ? this.failureMs * 2 ** (losses - 1) : value === undefined ? this.failureMs : this.successMs;
        const retryAt = this.now() + Math.min(MAX_WAIT_MS, Math.max(wait, took * REST_PER_WORK));
        this.rest(job.key, retryAt, losses);
        this.entries.set(job.key, {
          value, losses,
          retryAt,
          pending: false,
          listeners: [],
          sourceFingerprint: entry?.sourceFingerprint,
        });
        for (const listener of entry?.listeners ?? []) listener(value);
      }
    } finally {
      this.running = false;
    }
  }
}
