import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { randomBytes } from "node:crypto";

import { auth } from "@/lib/auth";

/** Start repository selection on GitHub for a signed-in CodeNook user. */
export async function GET() {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  const appBaseUrl =
    process.env.NEXT_PUBLIC_APP_BASE_URL ?? "http://localhost:3000";

  if (!session) {
    return NextResponse.redirect(new URL("/login", appBaseUrl));
  }

  // GitHub uses the App's public slug in installation URLs.
  const appSlug = process.env.GITHUB_APP_SLUG;

  if (!appSlug) {
    return NextResponse.json(
      { error: "GITHUB_APP_SLUG is not configured" },
      { status: 500 }
    );
  }

  // Send a fresh random value through GitHub and keep a copy in this browser.
  // The callback compares them to detect requests started by another browser.
  const state = randomBytes(32).toString("base64url");

  const installUrl = new URL(
    `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`
  );

  installUrl.searchParams.set("state", state);

  const response = NextResponse.redirect(installUrl);

  // Limit the cookie to the callback for ten minutes. SameSite=Lax lets the
  // browser send it on GitHub's redirect back, while HttpOnly hides it from JS.
  response.cookies.set("github_app_install_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/github/install/callback",
    maxAge: 10 * 60,
  });

  return response;
}
