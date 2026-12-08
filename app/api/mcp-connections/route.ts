/**
 * The signed-in user's Claude connections (Study MCP server, hosted,
 * STUDY_MCP=1): GET lists them with the connector URL, DELETE ?id=
 * disconnects one. 404 when MCP is off.
 */
import { mcpConnectionsDelete, mcpConnectionsGet, withTenant } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withTenant(mcpConnectionsGet);
export const DELETE = withTenant(mcpConnectionsDelete);
