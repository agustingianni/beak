// How often the oracle may answer. Every answer is a model call, and for a
// bot with docs that is about 30k tokens, so anyone who repeats the nick
// would otherwise spend money and flood the channel at the same rate.
//
//   perUser    seconds one nick waits between answers
//   perMinute  answers per minute for everyone together, which also covers
//              a flood from several nicks or a nick that keeps changing
//
// Each is off when unset. A mention over a limit gets no answer at all: a
// "slow down" reply would be one more line in the flood.
export interface RateLimitSettings {
  perUser?: number | undefined;
  perMinute?: number | undefined;
}

export class RateLimit {
  // Folded nick -> time of its last answer.
  private lastByUser = new Map<string, number>();
  // Times of the answers in the last minute, oldest first.
  private recent: number[] = [];

  constructor(private settings: RateLimitSettings) {}

  // Undefined if `nick` may get an answer now, which also counts it.
  // Otherwise the reason, for the log.
  take(nick: string, now = Date.now()): string | undefined {
    const { perUser, perMinute } = this.settings;
    // IRC nicks compare without case, so "Foo" cannot dodge "foo"'s wait.
    const key = nick.toLowerCase();

    if (perUser !== undefined) {
      const last = this.lastByUser.get(key);
      if (last !== undefined && now - last < perUser * 1000) {
        const wait = Math.ceil((perUser * 1000 - (now - last)) / 1000);
        return `${nick} asked again within ${perUser}s (${wait}s left)`;
      }
    }

    if (perMinute !== undefined) {
      this.recent = this.recent.filter((time) => now - time < 60_000);
      if (this.recent.length >= perMinute) {
        return `${perMinute} answers in the last minute`;
      }
    }

    if (perUser !== undefined) {
      this.lastByUser.set(key, now);
      // Forget nicks whose wait is over, so the map stays small.
      for (const [user, time] of this.lastByUser) {
        if (now - time >= perUser * 1000) this.lastByUser.delete(user);
      }
    }
    if (perMinute !== undefined) this.recent.push(now);
    return undefined;
  }
}
