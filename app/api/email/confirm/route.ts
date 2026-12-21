import { NextResponse } from "next/server";
import { confirmEmailSubscription } from "@/lib/email/subscriptions";
import { getPublicAppUrlForRequest } from "@/lib/email/config";
import { linkConfirmationPage, tokenFromPost } from "@/lib/email/linkConfirmationPage";

export const runtime = "nodejs";

// GET only shows a button, so link scanners that fetch the URL cannot confirm a
// subscription the address owner never asked for.
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") || "";
  if (!token) {
    const redirectUrl = new URL("/subscribe", getPublicAppUrlForRequest(request));
    redirectUrl.searchParams.set("status", "invalid");
    return NextResponse.redirect(redirectUrl);
  }
  return linkConfirmationPage("confirm", "/api/email/confirm", token);
}

export async function POST(request: Request) {
  const { token } = await tokenFromPost(request);
  const redirectUrl = new URL("/subscribe", getPublicAppUrlForRequest(request));

  if (!token) {
    redirectUrl.searchParams.set("status", "invalid");
    return NextResponse.redirect(redirectUrl, 303);
  }

  try {
    const subscriber = await confirmEmailSubscription(token);
    redirectUrl.searchParams.set("status", subscriber ? "confirmed" : "invalid");
  } catch {
    redirectUrl.searchParams.set("status", "error");
  }

  return NextResponse.redirect(redirectUrl, 303);
}
