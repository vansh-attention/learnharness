import { pluginTransport } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function GET_unscoped() { return pluginTransport.list(); }
function POST_unscoped(request: Request) { return pluginTransport.refresh(request); }
function PUT_unscoped(request: Request) { return pluginTransport.setCommunityEnabled(request); }
export const GET = withTenant(GET_unscoped);
export const POST = withTenant(POST_unscoped);
export const PUT = withTenant(PUT_unscoped);
