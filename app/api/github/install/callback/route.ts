import { cookies, headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { exchangeGitHubAppCode } from "@/lib/github-app";
import { prisma } from "@/lib/prisma";
import {
  getGitHubUserInstallation,
  getInstallationRepositories,
} from "@/module/github/lib/github";
import { syncGitHubInstallation } from "@/module/github/lib/installation";

/**
 * Handle GitHub App authorization, verify the user's identity
 * and save their personal GitHub installation.
 */
export async function GET(request: NextRequest) {
  const appBaseUrl =
    process.env.NEXT_PUBLIC_APP_BASE_URL ?? "http://localhost:3000";

  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session) {
    return NextResponse.redirect(new URL("/login", appBaseUrl));
  }

  const params = request.nextUrl.searchParams;
  const cookieStore = await cookies();

  // Verify that this callback belongs to an installation
  // request initiated from the same browser.
  const receivedState = params.get("state");
  const savedState = cookieStore.get("github_app_install_state")?.value;

  if (!receivedState || !savedState || receivedState !== savedState) {
    return NextResponse.json(
      { error: "GitHub authorization state did not match. Start again." },
      { status: 400 }
    );
  }

  // Expire the state cookie using the same path used
  // when the installation request was initiated.
  cookieStore.set("github_app_install_state", "", {
    path: "/api/github/install/callback",
    maxAge: 0,
  });

  // Return to the repository page if authorization was declined.
  if (params.get("error")) {
    return NextResponse.redirect(
      new URL("/dashboard/repository?github_install=cancelled", appBaseUrl)
    );
  }

  const code = params.get("code");

  if (!code) {
    return NextResponse.json(
      { error: "GitHub authorization code is missing." },
      { status: 400 }
    );
  }

  try {
    // Exchange the authorization code and retrieve GitHub identity.
    const token = await exchangeGitHubAppCode(code);

    const { user, installation } = await getGitHubUserInstallation(token);

    // Confirm the authorizing GitHub account belongs to
    // the currently authenticated CodeNook user.
    const linkedAccount = await prisma.account.findFirst({
      where: {
        userId: session.user.id,
        providerId: "github",
        accountId: String(user.id),
      },
      select: { id: true },
    });

    if (!linkedAccount) {
      return NextResponse.json(
        { error: "GitHub account does not match your CodeNook account." },
        { status: 403 }
      );
    }

    if (!installation) {
      return NextResponse.json(
        { error: "No active personal GitHub installation found." },
        { status: 403 }
      );
    }

    // Fetch repositories authorized through this installation.
    const repositories = await getInstallationRepositories(
      token,
      installation.id
    );

    // Save the installation and connect eligible repositories.
    // Subscription limits are enforced inside the transaction.
    const result = await syncGitHubInstallation({
      userId: session.user.id,
      installationId: installation.id,
      accountId: user.id,
      accountLogin: user.login,
      accountType: installation.target_type,
      repositories,
    });

    // Temporary response to verify repository synchronization.
    // We'll redirect to the repository dashboard after adding indexing.
    return NextResponse.json({
      message: "GitHub installation synchronized successfully.",
      ...result,
    });
  } catch (error) {
    // Avoid logging GitHub request objects containing credentials.
    console.error(
      "GitHub installation failed:",
      error instanceof Error ? error.message : "Unknown error"
    );

    return NextResponse.json(
      { error: "Could not finish GitHub authorization. Please try again." },
      { status: 500 }
    );
  }
}
