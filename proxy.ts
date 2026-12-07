import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { apiRequestRefusal } from "./src/server/desktop-access.ts";
import { HOSTED } from "./src/server/tenant.ts";

/** Protects API methods, including SSE and spending/settings routes. The one
 * streamed document route enforces the identical all-method request policy
 * inside its handler, avoiding Next's silently truncated Proxy body clone.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability.
 *
 * HOSTED MODE (STUDY_HOSTED=1): signed-out visitors are sent to /sign-in and
 * signed-out API calls get 401. This is only the fast cookie-presence check;
 * every API handler still verifies the session itself (withTenant). */
export function proxy(request: NextRequest) {
	const { pathname } = request.nextUrl;
	const api = pathname === "/api" || pathname.startsWith("/api/");
	if (api) {
		const refusal = apiRequestRefusal(request);
		if (refusal) {
			return NextResponse.json(
				{ error: refusal },
				{ status: 403, headers: { "Cache-Control": "no-store" } },
			);
		}
	}
	if (!HOSTED) return NextResponse.next();
	if (pathname === "/sign-in" || pathname.startsWith("/api/auth/")) return NextResponse.next();
	if (getSessionCookie(request)) return NextResponse.next();
	if (api) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, headers: { "Cache-Control": "no-store" } });
	return NextResponse.redirect(new URL("/sign-in", request.url));
}

export const config = {
	// Keep /api itself covered; exempt only the exact streamed endpoint, not
	// the documents subtree or other plugin routes. Pages are matched for the
	// hosted sign-in redirect (a pass-through otherwise); static assets are
	// not. Must remain static literals.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$).*)",
		"/((?!api|_next/static|_next/image|favicon\\.ico|icon|apple-icon|brand/|fonts/|plugin-authoring/).*)",
	],
};
