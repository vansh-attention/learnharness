import { handleChatRequest } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

async function POST_unscoped(req: Request) {
	return handleChatRequest(req);
}
export const POST = withTenant(POST_unscoped);
