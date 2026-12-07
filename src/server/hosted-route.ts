/**
 * THE PER-REQUEST USER GATE for API routes (hosted mode, 2026-12-07). Every
 * app/api route handler is exported through withTenant (tests/hosted-routes
 * asserts it). Outside hosted mode it returns the handler itself, so local
 * and desktop behaviour is byte-for-byte unchanged. In hosted mode it resolves
 * the signed-in user from the session cookie, refuses signed-out requests
 * with 401, and runs the handler (and all work it starts) as that user.
 */
import { HOSTED, runAsTenant, type Tenant } from "./tenant.ts";

// The hosted wrapper is async even when the handler is not; Next awaits route
// results either way, and outside hosted mode the handler itself is returned,
// so callers (and tests) keep the handler's exact type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withTenant<H extends (...args: any[]) => unknown>(handler: H): H {
	if (!HOSTED) return handler;
	return (async (...args: Parameters<H>) => {
		const { sessionTenant } = await import("./hosted-auth.ts");
		// Next passes the Request first even to handlers declared without it.
		const request = args[0] as Request;
		let tenant;
		try { tenant = await sessionTenant(request); }
		catch (error) {
			console.error("[hosted] session check failed:", error);
			return Response.json({ error: "Sign-in is unavailable right now." }, { status: 503 });
		}
		if (!tenant) return Response.json({ error: "Sign in to continue." }, { status: 401 });
		return runAsTenant(tenant, () => handler(...args));
	}) as unknown as H;
}

/** The signed-in user of the page being rendered (hosted mode), else null.
 *  Outside hosted mode there are no users: always null. */
export async function pageTenant(): Promise<Tenant | null> {
	if (!HOSTED) return null;
	const { headers } = await import("next/headers");
	const { sessionTenant } = await import("./hosted-auth.ts");
	return sessionTenant(await headers());
}

/** Run a server component's data reads as the signed-in user. Outside hosted
 *  mode it just runs them; signed out (hosted) it redirects to /sign-in. */
export async function withPageTenant<T>(read: () => T): Promise<Awaited<T>> {
	if (!HOSTED) return await read();
	const tenant = await pageTenant();
	if (!tenant) {
		const { redirect } = await import("next/navigation");
		return redirect("/sign-in");
	}
	return await runAsTenant(tenant, read);
}
