/**
 * HOSTED SIGN-IN (2026-12-07): Google accounts via Better Auth, for the
 * public multi-user build only (STUDY_HOSTED=1). Accounts and sessions live in
 * one SQLite file on the server's volume (Node's built-in node:sqlite, so no
 * native module): <LH_DATA_DIR>/accounts.db. Each signed-in user's records
 * live under users/<user id>/ (src/server/tenant.ts).
 *
 * Nothing here runs outside hosted mode; the module is only imported lazily
 * from the hosted code paths.
 */
import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { SHARED_DATA_ROOT } from "../../config.ts";
import { isTenantId, tenantFor, type Tenant } from "./tenant.ts";

/** Required environment for the hosted build. Missing values stop startup. */
const REQUIRED_ENV = ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

export function hostedAuthConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
	const problems = REQUIRED_ENV.filter((name) => !env[name]).map((name) => `${name} is not set`);
	if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) problems.push("BETTER_AUTH_SECRET must be at least 32 characters");
	return problems;
}

function options(): BetterAuthOptions {
	const problems = hostedAuthConfigProblems();
	if (problems.length) throw new Error(`Hosted sign-in is not configured: ${problems.join("; ")}`);
	fs.mkdirSync(SHARED_DATA_ROOT, { recursive: true });
	return {
		appName: "Study",
		baseURL: process.env.BETTER_AUTH_URL,
		secret: process.env.BETTER_AUTH_SECRET,
		database: new DatabaseSync(path.join(/* turbopackIgnore: true */ SHARED_DATA_ROOT, "accounts.db")),
		// Google only (owner decision): no passwords to store or reset.
		emailAndPassword: { enabled: false },
		socialProviders: {
			google: {
				clientId: process.env.GOOGLE_CLIENT_ID!,
				clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
				prompt: "select_account",
			},
		},
		session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
		advanced: { useSecureCookies: process.env.BETTER_AUTH_URL?.startsWith("https://") ?? false },
	};
}

type HostedAuth = ReturnType<typeof betterAuth>;
interface AuthGlobal { __studyHostedAuth?: Promise<HostedAuth> }

/** The one Better Auth instance (tables created on first use). Anchored on
 *  globalThis so separately compiled route modules share it. */
export function hostedAuth(): Promise<HostedAuth> {
	const global = globalThis as typeof globalThis & AuthGlobal;
	global.__studyHostedAuth ??= (async () => {
		const config = options();
		const { runMigrations } = await getMigrations(config);
		await runMigrations();
		return betterAuth(config);
	})();
	global.__studyHostedAuth.catch(() => { delete global.__studyHostedAuth; });
	return global.__studyHostedAuth;
}

/** The signed-in user's tenant for this request, or null when signed out. */
export async function sessionTenant(request: Request | Headers): Promise<Tenant | null> {
	const auth = await hostedAuth();
	const session = await auth.api.getSession({ headers: request instanceof Headers ? request : request.headers });
	const id = session?.user?.id;
	if (!isTenantId(id)) return null;
	return tenantFor(SHARED_DATA_ROOT, id);
}
