"use client";

/**
 * The "Connect to Claude" consent card (Study MCP server, 2026-12-08). Better
 * Auth sends the signed-in user here (with a signed OAuth request in the URL)
 * when an MCP client asks for access. Allow or Deny goes to /oauth2/consent;
 * the OAuth provider client plugin attaches the signed request, and the
 * answer's URL returns the user to the client.
 *
 * What it trusts (security review, owner 2026-12-08): anyone can register an
 * app, so a registered app's name, homepage and logo are only its own claims.
 * The card leads with where access actually goes (the redirect host from the
 * signed request), marks self-registered apps "Unverified", and shows a logo
 * and a verified host only for apps identified by URL (Client ID Metadata
 * Documents, e.g. claude.ai's own).
 */
import { useEffect, useState } from "react";
import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const authClient = createAuthClient({ plugins: [oauthProviderClient()] });

export interface PublicClient { client_name?: string; logo_uri?: string }

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function httpUrl(value: string | undefined): URL | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:" ? url : null;
	} catch { return null; }
}

/** What the card may say about an app, from facts it can stand behind. */
export function consentView(clientId: string, client: PublicClient | null, redirectUri: string) {
	const idUrl = httpUrl(clientId);
	// A Client ID Metadata Document: the id IS an https URL its owner serves.
	const verifiedHost = idUrl?.protocol === "https:" ? idUrl.host : null;
	const destination = httpUrl(redirectUri);
	const local = destination ? LOOPBACK_HOSTS.has(destination.hostname) : false;
	return {
		verifiedHost,
		name: client?.client_name?.trim() || null,
		destination: destination ? destination.host : null,
		local,
		logo: verifiedHost ? client?.logo_uri ?? null : null,
	};
}

interface ViewProps {
	productName: string;
	clientId: string;
	redirectUri: string;
	client: PublicClient | null;
	busy?: "allow" | "deny" | null;
	error?: string | null;
	onAnswer?: (accept: boolean) => void;
}

/** The card itself, without data loading (rendered in tests). */
export function ConnectCardView({ productName, clientId, redirectUri, client, busy = null, error = null, onAnswer }: ViewProps) {
	const view = consentView(clientId, client, redirectUri);
	const subject = view.verifiedHost && view.name ? view.name : "This app";

	return (
		<main data-testid="connect" className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
			<div className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-border bg-card p-6 text-center">
				{view.logo ? (
					// eslint-disable-next-line @next/next/no-img-element
					<img src={view.logo} alt="" aria-hidden="true" referrerPolicy="no-referrer" draggable={false} className="size-12 rounded-md" />
				) : null}
				<h1 className="font-title text-2xl text-foreground">
					{view.verifiedHost && view.name ? `Connect ${view.name} to ${productName}?` : `Connect an app to ${productName}?`}
				</h1>
				{view.verifiedHost ? (
					<p data-testid="connect-verified" className="text-xs text-muted-foreground">
						Verified: <span className="font-medium text-foreground">{view.verifiedHost}</span>
					</p>
				) : (
					<p data-testid="connect-unverified" className="text-xs text-muted-foreground">
						<span className="rounded-sm border border-border px-1.5 py-0.5 font-medium text-foreground">Unverified app</span>
						{view.name ? <> It calls itself <strong className="text-foreground">{view.name}</strong>.</> : null}
					</p>
				)}
				<p data-testid="connect-destination" className="text-sm text-foreground">
					Access goes to{" "}
					<strong>{view.destination ?? "an unknown address"}</strong>
					{view.local ? " (an app on this computer)" : ""}
				</p>
				<p className="max-w-sm text-sm text-muted-foreground">
					{subject} will be able to <strong className="text-foreground">read</strong> your {productName} lessons, plans, knowledge graph and uploaded files. It can&apos;t change anything.
				</p>
				<p className="max-w-sm text-xs text-muted-foreground">Only allow apps you trust. It stays connected until you disconnect it in Settings.</p>
				<div className="mt-2 flex w-full gap-2">
					<button
						type="button"
						data-testid="connect-deny"
						disabled={busy !== null}
						onClick={() => onAnswer?.(false)}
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
						onClick={() => onAnswer?.(true)}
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

export function ConnectCard({ productName, clientId, redirectUri }: { productName: string; clientId: string; redirectUri: string }) {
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

	return <ConnectCardView productName={productName} clientId={clientId} redirectUri={redirectUri} client={client} busy={busy} error={error} onAnswer={(accept) => void answer(accept)} />;
}
