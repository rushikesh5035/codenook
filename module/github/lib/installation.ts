import { prisma } from "@/lib/prisma";
import { getRepositoryQuota } from "@/module/payment/config/limits";

type InstallationRepository = {
  id: number;
  fullName: string;
};

type SyncGitHubInstallationInput = {
  userId: string;
  installationId: number;
  accountId: number;
  accountLogin: string;
  accountType: string;
  repositories: InstallationRepository[];
};

// Shared transaction settings for the remote PostgreSQL database.
const transactionOptions = {
  maxWait: 10000,
  timeout: 20000,
};

/**
 * Save a verified personal GitHub installation and connect
 * eligible repositories within a single database transaction.
 */
export async function syncGitHubInstallation({
  userId,
  installationId,
  accountId,
  accountLogin,
  accountType,
  repositories,
}: SyncGitHubInstallationInput) {
  const githubInstallationId = BigInt(installationId);
  const githubAccountId = BigInt(accountId);

  // A repository should only be processed once per request.
  const uniqueRepositories = Array.from(
    new Map(repositories.map((repo) => [repo.id, repo])).values()
  );

  return prisma.$transaction(async (tx) => {
    // Serialize connection requests for the same user.
    // Retrieve the subscription tier while acquiring the lock.
    const [user] = await tx.$queryRaw<{ subscriptionTier: string }[]>`
      SELECT "subscriptionTier"
      FROM "user"
      WHERE id = ${userId}
      FOR UPDATE
    `;

    if (!user) {
      throw new Error("User not found.");
    }

    // Collect the repository IDs currently authorized by GitHub.
    const selectedIds = uniqueRepositories.map((repo) => BigInt(repo.id));

    // Soft disconnect repositories removed from this GitHub account's
    // installation while preserving their records and review history.
    const disconnected = await tx.repository.updateMany({
      where: {
        userId,
        disconnectedAt: null,

        // Restrict reconciliation to this installation's GitHub account.
        githubInstallation: {
          is: {
            accountId: githubAccountId,
          },
        },

        githubId: {
          notIn: selectedIds,
        },
      },
      data: {
        disconnectedAt: new Date(),
        githubInstallationId: null,
        indexingStatus: null,
        indexingError: null,
      },
    });

    // A reinstallation creates a new installation ID.
    // Database relationships automatically detach old repositories
    // and remove obsolete installation-user associations.
    await tx.gitHubInstallation.deleteMany({
      where: {
        accountId: githubAccountId,
        id: { not: githubInstallationId },
      },
    });

    // Create the installation or refresh its account details.
    await tx.gitHubInstallation.upsert({
      where: { id: githubInstallationId },
      update: {
        accountLogin,
        accountType,
      },
      create: {
        id: githubInstallationId,
        accountId: githubAccountId,
        accountLogin,
        accountType,
      },
    });

    // Associate the verified installation with the CodeNook user.
    await tx.gitHubInstallationUser.upsert({
      where: {
        installationId_userId: {
          installationId: githubInstallationId,
          userId,
        },
      },
      update: {},
      create: {
        installationId: githubInstallationId,
        userId,
      },
    });

    // Fetch active and disconnected repositories so we can
    // distinguish new connections from reconnections.
    const existingRepositories = await tx.repository.findMany({
      where: { userId },
      select: {
        githubId: true,
        disconnectedAt: true,
      },
    });

    // Only active repositories consume subscription slots.
    const activeIds = new Set(
      existingRepositories
        .filter((repo) => repo.disconnectedAt === null)
        .map((repo) => repo.githubId)
    );

    // Previously disconnected repositories can be restored
    // without creating duplicate records.
    const disconnectedIds = new Set(
      existingRepositories
        .filter((repo) => repo.disconnectedAt !== null)
        .map((repo) => repo.githubId)
    );

    const alreadyConnected = uniqueRepositories.filter((repo) =>
      activeIds.has(BigInt(repo.id))
    );

    // Both new repositories and reconnections require available slots.
    const requestedRepositories = uniqueRepositories.filter(
      (repo) => !activeIds.has(BigInt(repo.id))
    );

    // Calculate quota after releasing removed repository slots.
    const quota = getRepositoryQuota(user.subscriptionTier, activeIds.size);

    const availableSlots = quota.remaining ?? requestedRepositories.length;

    const eligible = requestedRepositories.slice(0, availableSlots);
    const skipped = requestedRepositories.slice(availableSlots);

    // Split eligible repositories into reconnections and new records.
    const reconnecting = eligible.filter((repo) =>
      disconnectedIds.has(BigInt(repo.id))
    );

    const newRepositories = eligible.filter(
      (repo) => !disconnectedIds.has(BigInt(repo.id))
    );

    // Restore installation access for previously connected repositories.
    if (alreadyConnected.length) {
      await tx.repository.updateMany({
        where: {
          userId,
          githubId: {
            in: alreadyConnected.map((repo) => BigInt(repo.id)),
          },
        },
        data: { githubInstallationId },
      });
    }

    // Restore previously disconnected repositories.
    // Their original database IDs and review history are preserved.
    if (reconnecting.length) {
      await tx.repository.updateMany({
        where: {
          userId,
          githubId: {
            in: reconnecting.map((repo) => BigInt(repo.id)),
          },
        },
        data: {
          githubInstallationId,
          disconnectedAt: null,
          indexingStatus: "CONNECTING",
          indexingError: null,
          indexedAt: null,
        },
      });
    }

    // Save new repositories in a single database operation.
    if (newRepositories.length) {
      await tx.repository.createMany({
        data: newRepositories.map((repo) => {
          const [owner, name] = repo.fullName.split("/");

          return {
            githubId: BigInt(repo.id),
            name,
            owner,
            fullName: repo.fullName,
            url: `https://github.com/${repo.fullName}`,
            userId,
            githubInstallationId,
            indexingStatus: "CONNECTING" as const,
          };
        }),
      });
    }

    return {
      installationId,
      accountLogin,
      tier: user.subscriptionTier,
      repositoryLimit: quota.limit,
      totalConnected: quota.current + eligible.length,

      connected: newRepositories.map((repo) => repo.fullName),

      reconnected: reconnecting.map((repo) => repo.fullName),

      alreadyConnected: alreadyConnected.map((repo) => repo.fullName),

      disconnectedCount: disconnected.count,

      skipped: skipped.map((repo) => ({
        fullName: repo.fullName,
        reason: "SUBSCRIPTION_LIMIT_REACHED",
      })),
    };
  }, transactionOptions);
}
