/**
 * The signed-in user's Claude connections (Study MCP server, 2026-12-08):
 * which MCP clients they allowed, and disconnecting one.
 *
 * Disconnect removes the user's consent for that client AND deletes their
 * refresh tokens for it (Better Auth's consent deletion alone leaves refresh
 * tokens working). Access tokens are short-lived JWTs that can't be recalled,
 * so the MCP endpoint also requires a live consent on every request
 * (hasConsent): a disconnect takes effect on the client's next call.
 */
import { MCP_ENABLED } from "../tenant.ts";

export interface McpConnection {
	id: string;
	clientId: string;
	name: string;
	connectedAt: string;
}

interface Adapter {
	findMany<T>(args: { model: string; where: { field: string; value: unknown }[] }): Promise<T[]>;
	findOne<T>(args: { model: string; where: { field: string; value: unknown }[] }): Promise<T | null>;
	delete(args: { model: string; where: { field: string; value: unknown }[] }): Promise<void>;
	deleteMany(args: { model: string; where: { field: string; value: unknown }[] }): Promise<number>;
}

interface ConsentRow { id: string; clientId: string; userId: string; createdAt: Date | string }
interface ClientRow { clientId: string; name?: string | null; uri?: string | null }

async function adapter(): Promise<Adapter> {
	const { hostedAuth } = await import("../hosted-auth.ts");
	const context = await (await hostedAuth()).$context;
	return context.adapter as unknown as Adapter;
}

/** True when `userId` still allows `clientId` (checked on every MCP request). */
export async function hasConsent(userId: string, clientId: string): Promise<boolean> {
	if (!MCP_ENABLED || !clientId) return false;
	const row = await (await adapter()).findOne<ConsentRow>({
		model: "oauthConsent",
		where: [{ field: "userId", value: userId }, { field: "clientId", value: clientId }],
	});
	return row !== null;
}

/** The user's connected MCP clients, newest first. */
export async function listMcpConnections(userId: string): Promise<McpConnection[]> {
	const db = await adapter();
	const consents = await db.findMany<ConsentRow>({ model: "oauthConsent", where: [{ field: "userId", value: userId }] });
	const connections = await Promise.all(consents.map(async (consent) => {
		const client = await db.findOne<ClientRow>({ model: "oauthClient", where: [{ field: "clientId", value: consent.clientId }] });
		return {
			id: consent.id,
			clientId: consent.clientId,
			name: client?.name?.trim() || client?.uri || consent.clientId,
			connectedAt: new Date(consent.createdAt).toISOString(),
		};
	}));
	return connections.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
}

/** Disconnect one of the user's clients. False when it isn't theirs. */
export async function disconnectMcpConnection(userId: string, consentId: string): Promise<boolean> {
	const db = await adapter();
	const consent = await db.findOne<ConsentRow>({ model: "oauthConsent", where: [{ field: "id", value: consentId }] });
	if (!consent || consent.userId !== userId) return false;
	await db.deleteMany({ model: "oauthRefreshToken", where: [{ field: "userId", value: userId }, { field: "clientId", value: consent.clientId }] });
	await db.delete({ model: "oauthConsent", where: [{ field: "id", value: consentId }] });
	return true;
}
