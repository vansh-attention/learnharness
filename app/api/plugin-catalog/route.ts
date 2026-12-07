import { communityPluginCatalog } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function GET_unscoped(request: Request) { return communityPluginCatalog.list(request); }
export const GET = withTenant(GET_unscoped);
