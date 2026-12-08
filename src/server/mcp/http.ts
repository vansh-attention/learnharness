/**
 * HTTP entry points of the Study MCP server (owner, 2026-12-08). Every one
 * answers 404 unless MCP_ENABLED (hosted + STUDY_MCP=1).
 *
 * POST /api/mcp — the MCP endpoint. Not cookie-authenticated (withTenant):
 *   the caller is an MCP client holding an OAuth access token, verified by
 *   requireMcpAuth (signature, issuer, audience = this endpoint, expiry,
 *   study:read). The token's subject is the user whose data is read.
 *   Requests that carry cookies are refused, so a browser session can never
 *   stand in for a token.
 * GET /.well-known/oauth-protected-resource[/api/mcp] — RFC 9728 metadata
 *   (served by the Better Auth MCP plugin).
 * GET /.well-known/oauth-authorization-server[/api/auth] — RFC 8414
 *   metadata (served by the OAuth provider plugin).
 */
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { MCP_ENABLED, isTenantId, requireTenant } from "../tenant.ts";
import { disconnectMcpConnection, hasConsent, listMcpConnections } from "./connections.ts";

const NOT_FOUND = () => new Response("Not found", { status: 404 });

async function auth() {
	const { hostedAuth } = await import("../hosted-auth.ts");
	return hostedAuth();
}

/** POST /api/mcp */
export async function mcpEndpoint(request: Request): Promise<Response> {
	if (!MCP_ENABLED) return NOT_FOUND();
	if (request.headers.has("cookie")) {
		return Response.json({ error: "Send only the OAuth access token to this endpoint, without cookies." }, { status: 400 });
	}
	const { MCP_SCOPE, mcpResourceUrl } = await import("../hosted-auth.ts");
	const { serveStudyMcp } = await import("./study-mcp.ts");
	const protectedHandler = requireMcpAuth(await auth(), async (verified, claims) => {
		const userId = claims.sub;
		if (!isTenantId(userId)) return Response.json({ error: "This token has no valid user." }, { status: 401 });
		const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
		const clientId = typeof claims.azp === "string" ? claims.azp : "";
		// A disconnect in Settings takes effect at once, even for an unexpired token.
		if (!(await hasConsent(userId, clientId))) {
			return Response.json({ error: "This connection was removed. Connect Study again from Claude." }, { status: 401 });
		}
		return serveStudyMcp(verified, userId, clientId, scopes);
	}, { resource: mcpResourceUrl(), requiredScopes: [MCP_SCOPE] });
	return protectedHandler(request);
}

/** GET /api/mcp-connections (withTenant): the signed-in user's connected
 *  Claude apps, plus the connector URL to paste into Claude. */
export async function mcpConnectionsGet(): Promise<Response> {
	if (!MCP_ENABLED) return NOT_FOUND();
	const { mcpResourceUrl } = await import("../hosted-auth.ts");
	const connections = await listMcpConnections(requireTenant().userId);
	return Response.json({ url: mcpResourceUrl(), connections }, { headers: { "Cache-Control": "no-store" } });
}

/** DELETE /api/mcp-connections?id=<consent id> (withTenant): disconnect one. */
export async function mcpConnectionsDelete(request: Request): Promise<Response> {
	if (!MCP_ENABLED) return NOT_FOUND();
	const id = new URL(request.url).searchParams.get("id");
	if (!id) return Response.json({ error: "Missing connection id" }, { status: 400 });
	const removed = await disconnectMcpConnection(requireTenant().userId, id);
	return removed ? new Response(null, { status: 204 }) : Response.json({ error: "No such connection" }, { status: 404 });
}

/** Any other method on /api/mcp: this server is stateless and POST-only. */
export function mcpMethodNotAllowed(): Response {
	if (!MCP_ENABLED) return NOT_FOUND();
	return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

/** GET /.well-known/oauth-protected-resource[...] */
export async function protectedResourceMetadata(request: Request): Promise<Response> {
	if (!MCP_ENABLED) return NOT_FOUND();
	return (await auth()).handler(request);
}

/** GET /.well-known/oauth-authorization-server[...] */
export async function authorizationServerMetadata(request: Request): Promise<Response> {
	if (!MCP_ENABLED) return NOT_FOUND();
	// The plugin's endpoints exist only when MCP is on, so the base type lacks them.
	const serve = oauthProviderAuthServerMetadata((await auth()) as unknown as Parameters<typeof oauthProviderAuthServerMetadata>[0]);
	return serve(request);
}
