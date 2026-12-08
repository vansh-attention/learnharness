/**
 * RFC 8414 authorization-server metadata for the Study MCP sign-in (hosted,
 * STUDY_MCP=1): where clients register, authorize and get tokens. 404 when off.
 */
import { authorizationServerMetadata } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authorizationServerMetadata;
