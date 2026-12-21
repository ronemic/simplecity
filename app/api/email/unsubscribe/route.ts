import { NextResponse } from "next/server";
import { unsubscribeEmailSubscriber } from "@/lib/email/subscriptions";
import { getPublicAppUrlForRequest } from "@/lib/email/config";
import { linkConfirmationPage, tokenFromPost } from "@/lib/email/linkConfirmationPage";

export const runtime = "nodejs";

// GET only shows a button, so link scanners that fetch the URL change nothing.
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") || "";
  if (!token) {
    const redirectUrl = new URL("/subscribe", getPublicAppUrlForRequest(request));
    redirectUrl.searchParams.set("status", "invalid-unsubscribe");
    return NextResponse.redirect(redirectUrl);
  }
  return linkConfirmationPage("unsubscribe", "/api/email/unsubscribe", token);
}

export async function POST(request: Request) {
  const { token, oneClick } = await tokenFromPost(request);
  const redirectUrl = new URL("/subscribe", getPublicAppUrlForRequest(request));
  let status = "invalid-unsubscribe";

  if (token) {
    try {
      const subscriber = await unsubscribeEmailSubscriber(token);
      status = subscriber ? "unsubscribed" : "invalid-unsubscribe";
    } catch {
      status = "error";
    }
  }

  // A mail client's one-click unsubscribe (RFC 8058) wants a plain status.
  if (oneClick) {
    return new Response(null, { status: status === "error" ? 500 : status === "unsubscribed" ? 200 : 400 });
  }

  redirectUrl.searchParams.set("status", status);
  return NextResponse.redirect(redirectUrl, 303);
}
