"use server";

import { prisma } from "@/lib/prisma";
import {
  getRepositoryQuota,
  TIER_LIMITS,
} from "@/module/payment/config/limits";

export type subscriptionTier = "FREE" | "PRO";
export type subscriptionStatus = "ACTIVE" | "CANCELED" | "EXPIRED";

export interface UserLimits {
  tier: subscriptionTier;
  repositories: {
    current: number;
    limit: number | null; // null means unlimited
    canAdd: boolean;
  };

  reviews: {
    [repositoryId: string]: {
      current: number;
      limit: number | null;
      canAdd: boolean;
    };
  };
}

// get the limits for a user based on their subscription tier
export const getUserTier = async (
  userId: string
): Promise<subscriptionTier> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { subscriptionTier: true },
  });

  return (user?.subscriptionTier as subscriptionTier) || "FREE";
};

// get the usage for a user, if not exists, create a new one
const getUserUsage = async (userId: string) => {
  let usage = await prisma.userUsage.findUnique({
    where: { userId },
  });

  if (!usage) {
    usage = await prisma.userUsage.create({
      data: {
        userId,
        repositoryCount: 0,
        reviewCount: {},
      },
    });
  }

  return usage;
};

/**
 * Check whether the user has an available repository slot.
 * Useful for displaying connection availability in the UI.
 */
export const canConnectRepository = async (
  userId: string
): Promise<boolean> => {
  const [tier, count] = await Promise.all([
    getUserTier(userId),
    prisma.repository.count({
      where: {
        userId,
        disconnectedAt: null,
      },
    }),
  ]);

  return getRepositoryQuota(tier, count).canAdd;
};

// check if a user
export const canCreateReview = async (
  userId: string,
  repositoryId: string
): Promise<boolean> => {
  const tier = await getUserTier(userId);

  if (tier === "PRO") return true;

  const usage = await getUserUsage(userId);
  const reviewCounts = usage.reviewCount as Record<string, number>;
  const currentCount = reviewCounts[repositoryId] || 0;
  const limit = TIER_LIMITS.FREE.reviewPerRepository;

  return currentCount < limit;
};

/**
 * Increment the number of AI reviews consumed
 * for a specific repository.
 */
export const incrementReviewCount = async (
  userId: string,
  repositoryId: string
): Promise<void> => {
  const usage = await getUserUsage(userId);

  const reviewCounts = usage.reviewCount as Record<string, number>;

  reviewCounts[repositoryId] = (reviewCounts[repositoryId] || 0) + 1;

  await prisma.userUsage.update({
    where: { userId },
    data: {
      reviewCount: reviewCounts,
    },
  });
};

/**
 * Retrieve subscription limits and current usage
 * for the subscription dashboard.
 */
export const getRemainingLimits = async (
  userId: string
): Promise<UserLimits> => {
  // These queries are independent and can run concurrently.
  const [tier, usage, repositories] = await Promise.all([
    getUserTier(userId),
    getUserUsage(userId),
    prisma.repository.findMany({
      where: {
        userId,
        disconnectedAt: null,
      },
      select: { id: true },
    }),
  ]);

  const reviewCounts = usage.reviewCount as Record<string, number>;
  const reviewLimit =
    tier === "PRO" ? null : TIER_LIMITS.FREE.reviewPerRepository;

  const limits: UserLimits = {
    tier,
    repositories: getRepositoryQuota(tier, repositories.length),
    reviews: {},
  };

  // Calculate review usage for each connected repository.
  for (const repo of repositories) {
    const current = reviewCounts[repo.id] ?? 0;

    limits.reviews[repo.id] = {
      current,
      limit: reviewLimit,
      canAdd: reviewLimit === null || current < reviewLimit,
    };
  }

  return limits;
};

export const updateUserTier = async (
  userId: string,
  tier: subscriptionTier,
  status: subscriptionStatus,
  polarSubscriptionId?: string
): Promise<void> => {
  await prisma.user.update({
    where: { id: userId },
    data: {
      subscriptionTier: tier,
      subscriptionStatus: status,
      ...(polarSubscriptionId && { polarSubscriptionId }),
    },
  });
};

export const updatePolarCustomerId = async (
  userId: string,
  polarCustomerId: string
): Promise<void> => {
  await prisma.user.update({
    where: { id: userId },
    data: {
      polarCustomerId,
    },
  });
};
