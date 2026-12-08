/**
 * THE STUDY MCP ENDPOINT (hosted, STUDY_MCP=1; owner 2026-12-08). A user's
 * own Claude reads their Study data here with an OAuth access token. Not
 * wrapped in withTenant on purpose: the user comes from the verified token,
 * not a session cookie (src/server/mcp/http.ts). 404 when MCP is off.
 */
import { mcpEndpoint, mcpMethodNotAllowed } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = mcpEndpoint;
export const GET = mcpMethodNotAllowed;
export const DELETE = mcpMethodNotAllowed;
