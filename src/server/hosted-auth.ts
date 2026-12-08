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
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { SHARED_DATA_ROOT } from "../../config.ts";
import { isTenantId, tenantFor, MCP_ENABLED, type Tenant } from "./tenant.ts";

/** Required environment for the hosted build. Missing values stop startup. */
const REQUIRED_ENV = ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

/** The one OAuth scope the Study MCP server grants: read the user's own data. */
export const MCP_SCOPE = "study:read";
/** Standard OAuth scope for a refresh token: the connection lasts until the
 *  user disconnects it in Settings, which deletes the refresh tokens (owner
 *  2026-12-08), instead of asking them to reconnect every hour. */
export const MCP_OFFLINE_SCOPE = "offline_access";

/** The MCP endpoint's canonical resource URL (RFC 8707): tokens are bound to it. */
export function mcpResourceUrl(env: NodeJS.ProcessEnv = process.env): string {
	return `${(env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "")}/api/mcp`;
}

function loopbackHost(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function hostedAuthConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
	const problems = REQUIRED_ENV.filter((name) => !env[name]).map((name) => `${name} is not set`);
	if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) problems.push("BETTER_AUTH_SECRET must be at least 32 characters");
	if (env.STUDY_MCP === "1" && env.BETTER_AUTH_URL) {
		// OAuth tokens for the MCP server travel only over https (loopback excepted, for local testing).
		let url: URL | undefined;
		try { url = new URL(env.BETTER_AUTH_URL); } catch { problems.push("BETTER_AUTH_URL is not a valid URL"); }
		if (url && url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHost(url.hostname))) {
			problems.push("STUDY_MCP=1 needs an https BETTER_AUTH_URL (plain http only on localhost)");
		}
	}
	return problems;
}

/** Callbacks open Dynamic Client Registration accepts (owner, 2026-12-08):
 *  claude.ai / Claude Desktop, and http loopback on any port (Claude Code and
 *  other local tools). Anyone may register, so without this list an app could
 *  call itself "Claude" and send a user's sign-in code to its own site.
 *  Verified-by-URL clients (CIMD) never pass through registration. */
const CLAUDE_CALLBACKS = new Set(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export function mcpRedirectUriAllowed(uri: unknown): boolean {
	if (typeof uri !== "string") return false;
	if (CLAUDE_CALLBACKS.has(uri)) return true;
	let url: URL;
	try { url = new URL(uri); } catch { return false; }
	return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)
		&& url.username === "" && url.password === "" && !uri.includes("#");
}

/** Refuses a registration whose callbacks are not all on the list above. */
const registrationGuard = createAuthMiddleware(async (ctx) => {
	if (ctx.path !== "/oauth2/register") return;
	const uris: unknown = (ctx.body as { redirect_uris?: unknown } | undefined)?.redirect_uris;
	if (!Array.isArray(uris) || uris.length === 0 || !uris.every(mcpRedirectUriAllowed)) {
		throw new APIError("BAD_REQUEST", {
			error: "invalid_redirect_uri",
			error_description: "This server accepts registrations only for Claude (claude.ai, Claude Desktop) and local apps on localhost.",
		});
	}
});

/** The MCP sign-in server (owner, 2026-12-08): Better Auth's MCP plugin turns
 *  the Google sign-in into an OAuth 2.1 authorization server for the Study MCP
 *  endpoint. Clients identify themselves with a Client ID Metadata Document
 *  (what claude.ai prefers; fetched with the plugin's public-address-only
 *  transport) or, as a fallback, open Dynamic Client Registration, limited to
 *  Claude's and local callbacks (registrationGuard). Neither grants anything
 *  by itself: every token still needs the user's own sign-in and their Allow
 *  on /connect, which shows where access goes and marks self-registered apps
 *  as unverified. Read-only by construction: study:read is the only data
 *  scope (offline_access only adds a refresh token). */
function mcpPlugins(): NonNullable<BetterAuthOptions["plugins"]> {
	return [
		jwt(),
		mcp({
			loginPage: "/sign-in",
			consentPage: "/connect",
			resource: mcpResourceUrl(),
			scopes: [MCP_SCOPE, MCP_OFFLINE_SCOPE],
			clientRegistrationDefaultScopes: [MCP_SCOPE, MCP_OFFLINE_SCOPE],
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			// Loopback-only registrations that omit application_type are native
			// apps (Claude Code, older releases); web apps keep the strict rules.
			clientRegistrationDefaultApplicationType: "infer",
		}),
		cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
	];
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
		...(MCP_ENABLED ? { plugins: mcpPlugins(), hooks: { before: registrationGuard } } : {}),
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
