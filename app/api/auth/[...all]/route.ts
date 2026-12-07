/**
 * Hosted sign-in endpoints (Better Auth: Google OAuth start, callback,
 * session, sign-out). Public by design: these routes are how a visitor gets
 * a session, so they are the one API subtree not wrapped in withTenant.
 * Outside hosted mode there is no sign-in and every path is 404.
 */
import { HOSTED } from "@/src/server/tenant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
	if (!HOSTED) return new Response("Not found", { status: 404 });
	const { hostedAuth } = await import("@/src/server/hosted-auth");
	return (await hostedAuth()).handler(request);
}

export const GET = handle;
export const POST = handle;
