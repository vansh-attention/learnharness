/**
 * RFC 9728 protected-resource metadata for the Study MCP endpoint (hosted,
 * STUDY_MCP=1). MCP clients start sign-in discovery here. 404 when off.
 */
import { protectedResourceMetadata } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = protectedResourceMetadata;
