import { createPluginDocumentRoute, pluginTransport } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// This exact route skips Proxy body cloning, NOT desktop authentication.
const handlers = createPluginDocumentRoute(pluginTransport);
export const POST = withTenant(handlers.POST);
export const OPTIONS = handlers.OPTIONS;
export const GET = withTenant(handlers.GET);
export const HEAD = handlers.HEAD;
export const PUT = withTenant(handlers.PUT);
export const PATCH = withTenant(handlers.PATCH);
export const DELETE = withTenant(handlers.DELETE);
