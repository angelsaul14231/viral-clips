import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { appUrl, fbAppId } from "@/lib/graph";
import { IG_OAUTH } from "@/lib/igServer";

export const dynamic = "force-dynamic";

/** Login de Instagram (no Facebook): la cuenta se conecta con su propio permiso de publicación. */
export async function GET(req: NextRequest) {
  const appId = fbAppId();
  if (!appId) {
    return NextResponse.redirect(`${appUrl(new URL(req.url).origin)}/autopiloto?ig=Falta%20FB_APP_ID%20en%20Vercel`);
  }
  const { origin } = new URL(req.url);
  const redirectUri = `${appUrl(origin)}/api/ig/auth/callback`;
  const state = crypto.randomBytes(24).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 40);
  const url =
    `${IG_OAUTH}?client_id=${encodeURIComponent(appId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent("instagram_business_basic,instagram_business_content_publish")}` +
    `&response_type=code&state=${state}`;
  const r = NextResponse.redirect(url);
  r.cookies.set("ig_oauth_state", state, {
    httpOnly: true, sameSite: "lax", secure: true, maxAge: 600, path: "/",
  });
  return r;
}
