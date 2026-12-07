import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

type GitHubInstallationTokenResponse = {
  token: string;
  expires_at: string;
};

function toBase64Url(value: string | Buffer) {
  return Buffer.from(value)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export async function createGithubAppJwt() {
  const appId = process.env.GITHUB_APP_ID;
  const privateKeyPath = process.env.GITHUB_APP_PRIVATE_KEY_PATH;

  if (!appId || !privateKeyPath) {
    throw new Error(
      "Set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH in .env"
    );
  }

  const privateKey = await readFile(privateKeyPath, "utf-8");
  const now = Math.floor(Date.now() / 1000);

  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));

  const payload = toBase64Url(
    JSON.stringify({
      iat: now - 60,
      exp: now + 9 * 60,
      iss: appId,
    })
  );

  const unsignedToken = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsignedToken);
  signer.end();

  const signature = signer.sign(privateKey).toString("base64url");

  return `${unsignedToken}.${signature}`;
}

export async function getGitHubAppDetails() {
  const jwt = await createGithubAppJwt();

  const response = await fetch("https://api.github.com/app", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${jwt}`,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`GitHub App check failed with HTTP ${response.status}`);
  }

  const app = (await response.json()) as {
    id: number;
    slug: string;
    name: string;
  };

  return { id: app.id, slug: app.slug, name: app.name };
}

/**
 * Generates a short-lived installation access token.
 *
 * This allows CodeNook to access repositories authorized
 * through a specific GitHub App installation without
 * requiring an active user session.
 *
 * GitHub installation access tokens expire after one hour.
 */
export async function getGitHubInstallationToken(
  installationId: number | bigint
) {
  // Authenticate CodeNook as a GitHub App using its private key.
  const jwt = await createGithubAppJwt();

  // Exchange the App JWT for an access token belonging to the specified GitHub App installation.
  const response = await fetch(
    `https://api.github.com/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${jwt}`,
        "X-GitHub-Api-Version": "2026-03-10",
      },
      cache: "no-store",
    }
  );

  if (!response.ok) {
    throw new Error(
      `Failed to generate installation access token. HTTP ${response.status}`
    );
  }

  const data = (await response.json()) as GitHubInstallationTokenResponse;

  // Return the token and its expiration time for server-side use.
  return {
    token: data.token,
    expiresAt: data.expires_at,
  };
}

/**
 * Exchange GitHub's temporary authorization code for a
 * GitHub App user access token.
 *
 * This token is used during installation to verify the
 * GitHub user's identity and accessible repositories.
 */
export async function exchangeGitHubAppCode(code: string) {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("GitHub App credentials are missing.");
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
    }),
    cache: "no-store",
  });

  const data = (await response.json()) as {
    access_token?: string;
    error?: string;
  };

  if (!response.ok || !data.access_token) {
    throw new Error("GitHub App authorization failed.");
  }

  return data.access_token;
}
