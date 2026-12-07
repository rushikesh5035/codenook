import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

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
