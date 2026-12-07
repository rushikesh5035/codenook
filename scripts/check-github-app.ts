import "dotenv/config";

import { getGitHubAppDetails } from "@/lib/github-app";

try {
  const app = await getGitHubAppDetails();

  console.log(`GitHub App credentials work: ${app.name} (${app.slug})`);
  console.log(`App ID: ${app.id}`);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "GitHub App check failed"
  );
  process.exitCode = 1;
}
