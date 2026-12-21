function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

export const config = {
  /** Real seconds per simulated minute. 6 means a 40-minute delivery plays out in 4 minutes. */
  get simSecondsPerMinute(): number {
    return intEnv("SIM_SECONDS_PER_MINUTE", 6);
  },
  evalTokenTtlMs: 7 * 24 * 60 * 60 * 1000,
  evalTokenRateLimitPerMinute: 120,
};
