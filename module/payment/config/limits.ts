/**
 * Defines the usage limits for each subscription tier.
 *
 * A null value represents unlimited usage.
 *
 * These limits are shared across repository connection,
 * PR review validation and subscription usage calculations.
 */
export const TIER_LIMITS = {
  FREE: {
    repositories: 3,
    reviewPerRepository: 5,
  },
  PRO: {
    repositories: null,
    reviewPerRepository: null,
  },
} as const;

/**
 * Calculate repository usage and available connection slots.
 * A null limit represents unlimited repository connections.
 */
export function getRepositoryQuota(tier: string, current: number) {
  const limit =
    tier === "PRO"
      ? TIER_LIMITS.PRO.repositories
      : TIER_LIMITS.FREE.repositories;

  return {
    current,
    limit,
    remaining: limit === null ? null : Math.max(0, limit - current),
    canAdd: limit === null || current < limit,
  };
}
