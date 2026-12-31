import type { StreamingRole } from '@camera.ui/sdk';

export interface AutoQualityOptions {
  path: () => string | undefined;
  canSwitch: () => boolean;
  overloaded: () => Promise<boolean | undefined>;
  lower: () => StreamingRole | undefined;
  higher: () => StreamingRole | undefined;
  test: (role: StreamingRole, signal: AbortSignal) => Promise<boolean | undefined>;
  change: (role: StreamingRole) => void;
}

interface SharedLink {
  path?: string;
  role: StreamingRole;
  learnedAt: number;
  raisedAt: number;
  raisedBy?: AutoQuality;
  loweredAt: number;
  testAt: number;
  testPause: number;
  testing: boolean;
  settledAt: number;
}

const CHECK_MS = 1000;
const OVERLOADED_WINDOW_MS = 6000;
const OVERLOADED_CHECKS = 3;
const OVERLOADED_CHECKS_IN_TEST = 2;
const CALM_MS = 5000;
const REMEMBER_MS = 10 * 60_000;
const TEST_PAUSE_MS = 60_000;
const TEST_PAUSE_MAX_MS = 30 * 60_000;
const NEXT_TEST_MS = 5000;
const SETTLE_MS = 4000;
const OWN_SETTLE_MS = 3000;
const RAISE_HELD_MS = 2 * 60_000;
const RAISED_ONE_YIELDS_MS = 10_000;
const SILENT_SOURCE_PAUSE_MS = 10 * 60_000;

const running = new Set<AutoQuality>();
let link = newLink();

function newLink(path?: string): SharedLink {
  return {
    path,
    role: 'high-resolution',
    learnedAt: -Infinity,
    raisedAt: -Infinity,
    loweredAt: -Infinity,
    testAt: 0,
    testPause: TEST_PAUSE_MS,
    testing: false,
    settledAt: 0,
  };
}

function linkOf(path: string | undefined): SharedLink {
  if (link.path !== path) link = newLink(path);
  return link;
}

export function startingRole(path: string | undefined): StreamingRole {
  const { role, learnedAt } = linkOf(path);
  return performance.now() - learnedAt < REMEMBER_MS ? role : 'high-resolution';
}

export class AutoQuality {
  private timer: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  private overloadedAt: number[] = [];
  private calmSince = 0;
  private ownTestAt = 0;
  private ownSettledAt = 0;
  private test: AbortController | undefined;

  constructor(private readonly options: AutoQualityOptions) {}

  public start(): void {
    if (this.timer !== undefined) return;
    this.forget();
    running.add(this);
    this.timer = setInterval(() => {
      this.check().catch(() => {});
    }, CHECK_MS);
  }

  public stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.test?.abort();
    running.delete(this);
    // one stream less leaves room for the others
    if (running.size > 0) {
      link.testAt = Math.min(link.testAt, performance.now() + NEXT_TEST_MS);
      link.testPause = TEST_PAUSE_MS;
    }
  }

  private forget(): void {
    this.overloadedAt = [];
    this.calmSince = performance.now();
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    if (!this.options.canSwitch()) {
      this.test?.abort();
      this.forget();
      return;
    }

    this.checking = true;
    const overloaded = await this.options.overloaded().finally(() => (this.checking = false));
    if (this.timer === undefined) return;

    const now = performance.now();
    // what a test or the stream before left in the queue is not the fault of what plays
    if (now < Math.max(this.ownSettledAt, linkOf(this.options.path()).settledAt)) {
      this.forget();
      return;
    }
    this.overloadedAt = this.overloadedAt.filter((at) => now - at < OVERLOADED_WINDOW_MS);
    if (overloaded) {
      this.overloadedAt.push(now);
      this.calmSince = now;
    }

    if (this.test) {
      if (this.overloadedAt.length < OVERLOADED_CHECKS_IN_TEST) return;
      this.test.abort();
      this.pauseTests(now);
    } else if (this.overloadedAt.length >= OVERLOADED_CHECKS) {
      this.goDown(now);
    } else if (overloaded === false && now - this.calmSince >= CALM_MS) {
      this.tryHigher(now);
    }
  }

  private goDown(now: number): void {
    this.forget();
    const role = this.options.lower();
    if (!role) return;

    const shared = linkOf(this.options.path());
    // the stream that was just raised filled the way, it goes back first
    const justRaised = now - shared.raisedAt < RAISED_ONE_YIELDS_MS;
    if (justRaised && shared.raisedBy !== this) return;

    if (now - shared.raisedAt < RAISE_HELD_MS) {
      shared.testPause = Math.min(shared.testPause * 2, TEST_PAUSE_MAX_MS);
    } else if (now - shared.loweredAt >= RAISE_HELD_MS) {
      shared.testPause = TEST_PAUSE_MS;
    }
    if (justRaised) shared.settledAt = now + SETTLE_MS;
    shared.raisedAt = -Infinity;
    shared.raisedBy = undefined;
    shared.loweredAt = now;
    shared.testAt = now + shared.testPause;
    this.change(role, shared, now);
  }

  private async tryHigher(now: number): Promise<void> {
    const shared = linkOf(this.options.path());
    if (shared.testing || now < Math.max(shared.testAt, this.ownTestAt)) return;
    const role = this.options.higher();
    if (!role) return;

    const test = new AbortController();
    this.test = test;
    shared.testing = true;
    const passed = await this.options.test(role, test.signal).catch(() => undefined);
    shared.testing = false;
    this.test = undefined;
    if (test.signal.aborted || !this.options.canSwitch()) return;

    const done = performance.now();
    if (passed) {
      shared.raisedAt = done;
      shared.raisedBy = this;
      shared.testAt = done + NEXT_TEST_MS;
      this.forget();
      this.change(role, shared, done);
    } else if (passed === false) {
      this.pauseTests(done);
    } else {
      this.ownTestAt = done + SILENT_SOURCE_PAUSE_MS;
    }
  }

  private pauseTests(now: number): void {
    const shared = linkOf(this.options.path());
    shared.testPause = Math.min(shared.testPause * 2, TEST_PAUSE_MAX_MS);
    shared.testAt = now + shared.testPause;
    shared.settledAt = now + SETTLE_MS;
  }

  private change(role: StreamingRole, shared: SharedLink, now: number): void {
    shared.role = role;
    shared.learnedAt = now;
    this.ownSettledAt = now + OWN_SETTLE_MS;
    this.options.change(role);
  }
}
