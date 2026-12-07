import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type GitHubTokenResponse = {
  access_token?: string;
  error?: string;
  error_description?: string;
};

type GitHubUser = {
  id: number;
  login: string;
};

type GitHubInstallation = {
  id: number;
  account: {
    login: string;
    type: string;
  };
  repository_selection: "all" | "selected";
};

type GitHubInstallationResponse = {
  installations: GitHubInstallation[];
};

type GitHubRepository = {
  id: number;
  full_name: string;
  private: boolean;
  default_branch: string;
};

/** Collect repositories accessible to both the authorizing user and this installation. */
async function getInstallationRepositories(
  installationId: number,
  githubHeaders: HeadersInit
) {
  // Each installation has its own repository selection and page numbers.
  const repositories: GitHubRepository[] = [];
  const pageSize = 100;

  for (let page = 1; ; page++) {
    const response = await fetch(
      `https://api.github.com/user/installations/${installationId}/repositories?per_page=${pageSize}&page=${page}`,
      { headers: githubHeaders, cache: "no-store" }
    );

    // A failed page would leave us with an incomplete list of granted repositories.
    if (!response.ok) {
      throw new Error(
        `Could not read page ${page} for installation ${installationId} (HTTP ${response.status})`
      );
    }

    const data = (await response.json()) as {
      total_count: number;
      repositories: GitHubRepository[];
    };
    repositories.push(...data.repositories);

    // total_count covers all pages, including when the last page is exactly full.
    if (repositories.length >= data.total_count) return repositories;

    // Stop if GitHub reports more results but the current page makes no progress.
    if (data.repositories.length === 0) {
      throw new Error(
        `Incomplete repository list for installation ${installationId}`
      );
    }
  }
}

/** Handle GitHub's return after authorization and preview repository access. */
export async function GET(request: NextRequest) {
  const appBaseUrl =
    process.env.NEXT_PUBLIC_APP_BASE_URL ?? "http://localhost:3000";

  const session = await auth.api.getSession({
    headers: await headers(),
  });

  const callbackUrl = new URL("/dashboard/repositories", appBaseUrl);

  const githubError = request.nextUrl.searchParams.get("error");

  // GitHub can return an error instead of a code if the user declines access.
  if (githubError) {
    callbackUrl.searchParams.set("github_install", "cancelled");
    return NextResponse.redirect(callbackUrl);
  }

  if (!session) {
    return NextResponse.redirect(new URL("/login", appBaseUrl));
  }

  // Check the value from the start route before exchanging any code.
  // This protects against cross-site request forgery (CSRF).
  const receivedState = request.nextUrl.searchParams.get("state");
  const savedState = request.cookies.get("github_app_install_state")?.value;

  if (!receivedState || !savedState || receivedState !== savedState) {
    return NextResponse.json(
      { error: "GitHub authorization state did not match. Start again." },
      { status: 400 }
    );
  }

  const code = request.nextUrl.searchParams.get("code");
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;

  if (!code || !clientId || !clientSecret) {
    return NextResponse.json(
      { error: "GitHub callback is missing required configuration." },
      { status: 400 }
    );
  }

  try {
    // Exchange the one-time code on the server so the client secret stays private.
    // This GitHub App user token lets us check who authorized the App.
    const tokenResponse = await fetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          state: receivedState,
        }),
        cache: "no-store",
      }
    );

    const tokenData = (await tokenResponse.json()) as GitHubTokenResponse;

    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error("GitHub App token exchange failed:", tokenData.error);
      return NextResponse.json(
        { error: "GitHub authorization could not be completed." },
        { status: 502 }
      );
    }

    const githubHeaders = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${tokenData.access_token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };

    // Both requests use the same token and can run independently.
    // GitHub may return multiple installations accessible to this user.
    const [userResponse, installationsResponse] = await Promise.all([
      fetch("https://api.github.com/user", {
        headers: githubHeaders,
        cache: "no-store",
      }),
      fetch("https://api.github.com/user/installations", {
        headers: githubHeaders,
        cache: "no-store",
      }),
    ]);

    if (!userResponse.ok || !installationsResponse.ok) {
      return NextResponse.json(
        {
          error:
            "GitHub authorized the App, but its installation could not be read.",
        },
        { status: 502 }
      );
    }

    const githubUser = (await userResponse.json()) as GitHubUser;

    // The browser may be signed into a different GitHub account than the one
    // linked to this CodeNook session. Compare stable IDs before listing repos.
    const linkedGitHubAccount = await prisma.account.findFirst({
      where: {
        userId: session.user.id,
        providerId: "github",
      },
      select: {
        accountId: true,
      },
    });

    if (
      !linkedGitHubAccount ||
      linkedGitHubAccount.accountId !== String(githubUser.id)
    ) {
      return NextResponse.json(
        {
          error:
            "The GitHub account that installed the App does not match the GitHub account linked to this CodeNook user.",
        },
        { status: 403 }
      );
    }

    const installationsData =
      (await installationsResponse.json()) as GitHubInstallationResponse;

    // Use installation IDs returned by GitHub instead of trusting a URL parameter.
    // Keep each account's repositories grouped under its installation.
    const installationSummaries = await Promise.all(
      installationsData.installations.map(async (installation) => {
        const repositories = await getInstallationRepositories(
          installation.id,
          githubHeaders
        );

        return {
          installationId: installation.id,
          account: installation.account.login,
          repositorySelection: installation.repository_selection,
          repositoryCount: repositories.length,
          repositories: repositories.map((repository) => ({
            id: repository.id,
            fullName: repository.full_name,
            isPrivate: repository.private,
            defaultBranch: repository.default_branch,
          })),
        };
      })
    );

    // Return only the preview fields. The token stays on the server and
    // this step does not create repository records or schedule indexing.
    const response = NextResponse.json({
      message:
        "GitHub App authorization succeeded. No repositories have been saved yet.",
      githubAccount: {
        id: githubUser.id,
        login: githubUser.login,
      },
      installations: installationSummaries,
    });

    response.cookies.delete("github_app_install_state");
    return response;
  } catch (error) {
    console.error("GitHub App callback failed:", error);

    return NextResponse.json(
      { error: "Could not finish GitHub authorization. Please try again." },
      { status: 500 }
    );
  }
}
