import "dotenv/config";

import { getGitHubInstallationToken } from "@/lib/github-app";

type GitHubRepository = {
  id: number;
  full_name: string;
  private: boolean;
  default_branch: string;
};

type GitHubRepositoriesResponse = {
  total_count: number;
  repositories: GitHubRepository[];
};

try {
  // Read the installation ID from the terminal command.
  const installationId = Number(process.argv[2]);

  if (!Number.isSafeInteger(installationId) || installationId <= 0) {
    throw new Error("Please provide a valid installation ID.");
  }

  // Generate an installation access token using our GitHub App JWT.
  const { token, expiresAt } = await getGitHubInstallationToken(installationId);

  // Never print the actual access token.
  console.log("Installation access token generated successfully.");
  console.log("Installation ID:", installationId);
  console.log("Token expires at:", expiresAt);

  // Fetch repositories accessible to this specific installation.
  // This first page is sufficient for our three-repository test.
  const response = await fetch(
    "https://api.github.com/installation/repositories?per_page=100",
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10",
      },
      cache: "no-store",
    }
  );

  if (!response.ok) {
    throw new Error(
      `Failed to fetch installation repositories. HTTP ${response.status}`
    );
  }

  const data = (await response.json()) as GitHubRepositoriesResponse;

  console.log("Total repositories:", data.total_count);

  // Display only the repository information needed for verification.
  console.table(
    data.repositories.map((repo) => ({
      id: repo.id,
      repository: repo.full_name,
      private: repo.private,
      branch: repo.default_branch,
    }))
  );
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "GitHub installation check failed."
  );

  process.exitCode = 1;
}
