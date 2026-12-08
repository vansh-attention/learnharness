"use client";

/**
 * The "Connect to Claude" consent card (Study MCP server, 2026-12-08). Better
 * Auth sends the signed-in user here (with a signed OAuth request in the URL)
 * when an MCP client asks for access. Allow or Deny goes to /oauth2/consent;
 * the OAuth provider client plugin attaches the signed request, and the
 * answer's URL returns the user to the client.
 */
import { useEffect, useState } from "react";
import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const authClient = createAuthClient({ plugins: [oauthProviderClient()] });

interface PublicClient { client_name?: string; client_uri?: string; logo_uri?: string }

/** The host a user can recognise: the client id when it is a URL (a Client
 *  ID Metadata Document), else the client's own homepage. */
function clientHost(clientId: string, client: PublicClient | null): string | null {
	for (const candidate of [clientId, client?.client_uri]) {
		if (!candidate) continue;
		try {
			const url = new URL(candidate);
			if (url.protocol === "https:" || url.protocol === "http:") return url.host;
		} catch { /* not a URL */ }
	}
	return null;
}

export function ConnectCard({ productName, clientId }: { productName: string; clientId: string }) {
	const [client, setClient] = useState<PublicClient | null>(null);
	const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		void authClient.$fetch<PublicClient>("/oauth2/public-client", { method: "GET", query: { client_id: clientId } })
			.then((result) => { if (live && result.data) setClient(result.data); })
			.catch(() => {});
		return () => { live = false; };
	}, [clientId]);

	async function answer(accept: boolean) {
		setBusy(accept ? "allow" : "deny");
		setError(null);
		try {
			const result = await authClient.$fetch<{ url?: string }>("/oauth2/consent", { method: "POST", body: { accept } });
			const url = result.data?.url;
			if (result.error || !url) throw new Error("consent failed");
			window.location.href = url;
		} catch {
			setError("That didn't go through. Start the connection again from Claude.");
			setBusy(null);
		}
	}

	const name = client?.client_name?.trim() || "An app";
	const host = clientHost(clientId, client);

	return (
		<main data-testid="connect" className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
			<div className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-border bg-card p-6 text-center">
				{client?.logo_uri ? (
					// eslint-disable-next-line @next/next/no-img-element
					<img src={client.logo_uri} alt="" aria-hidden="true" referrerPolicy="no-referrer" draggable={false} className="size-12 rounded-md" />
				) : null}
				<h1 className="font-title text-2xl text-foreground">Connect {name} to {productName}?</h1>
				{host ? <p data-testid="connect-host" className="text-xs text-muted-foreground">From <span className="font-medium text-foreground">{host}</span></p> : null}
				<p className="max-w-sm text-sm text-muted-foreground">
					{name} will be able to <strong className="text-foreground">read</strong> your {productName} lessons, plans, knowledge graph and uploaded files. It can&apos;t change anything.
				</p>
				<p className="max-w-sm text-xs text-muted-foreground">Only allow apps you trust. It stays connected until you disconnect it in Settings.</p>
				<div className="mt-2 flex w-full gap-2">
					<button
						type="button"
						data-testid="connect-deny"
						disabled={busy !== null}
						onClick={() => void answer(false)}
						className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground disabled:opacity-60"
					>
						{busy === "deny" ? "Cancelling…" : "Deny"}
					</button>
					<button
						type="button"
						data-slot="button"
						data-variant="default"
						data-testid="connect-allow"
						disabled={busy !== null}
						onClick={() => void answer(true)}
						className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
					>
						{busy === "allow" ? "Connecting…" : "Allow"}
					</button>
				</div>
				{error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
			</div>
		</main>
	);
}
