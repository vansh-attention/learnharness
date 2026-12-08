"use client";

/**
 * Settings → "Connect to Claude" (hosted, STUDY_MCP=1; owner 2026-12-08):
 * the connector URL to paste into Claude, short steps per Claude app, and the
 * user's connected apps with Disconnect. Read-only access is all a
 * connection ever gets (the server grants study:read only).
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface Connection { id: string; clientId: string; name: string; connectedAt: string }
interface ConnectionsResponse { url: string; connections: Connection[] }

export function ClaudeConnector() {
	const [data, setData] = useState<ConnectionsResponse | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [removing, setRemoving] = useState<string | null>(null);

	const load = useCallback(async () => {
		const res = await fetch("/api/mcp-connections").catch(() => null);
		if (!res?.ok) { setError("Couldn't load your connections."); return; }
		setError(null);
		setData((await res.json()) as ConnectionsResponse);
	}, []);

	useEffect(() => { void load(); }, [load]);

	async function copy() {
		if (!data) return;
		await navigator.clipboard.writeText(data.url).catch(() => {});
		setCopied(true);
		window.setTimeout(() => setCopied(false), 1500);
	}

	async function disconnect(id: string) {
		setRemoving(id);
		const res = await fetch(`/api/mcp-connections?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
		setRemoving(null);
		if (!res?.ok) { setError("Couldn't disconnect that app. Try again."); return; }
		await load();
	}

	return (
		<div data-testid="claude-connector" className="flex flex-col gap-3 text-sm">
			<p className="text-muted-foreground">
				Let your own Claude read your lessons, plans, knowledge graph and uploaded files. It can only read; it can&apos;t change anything.
			</p>
			<div className="flex items-center gap-2">
				<code data-testid="connector-url" className="min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs text-foreground">
					{data?.url ?? "…"}
				</code>
				<Button type="button" variant="outline" size="sm" disabled={!data} onClick={() => void copy()}>
					{copied ? "Copied" : "Copy"}
				</Button>
			</div>
			<ol className="flex list-decimal flex-col gap-1 pl-5 text-xs text-muted-foreground">
				<li><span className="text-foreground">claude.ai or Claude Desktop:</span> Settings → Connectors → Add custom connector, paste the URL, then sign in and allow.</li>
				<li><span className="text-foreground">Claude Code:</span> run <code className="font-mono">claude mcp add --transport http study {data?.url ?? "<url>"}</code>, then <code className="font-mono">/mcp</code> to sign in.</li>
			</ol>
			<div className="flex flex-col gap-1.5">
				<p className="text-xs font-medium text-foreground">Connected apps</p>
				{data && data.connections.length === 0 ? <p className="text-xs text-muted-foreground">None yet.</p> : null}
				{data?.connections.map((connection) => (
					<div key={connection.id} data-testid="connection-row" className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm text-foreground">{connection.name}</p>
							<p className="text-[11px] text-muted-foreground">Connected {new Date(connection.connectedAt).toLocaleDateString()}</p>
						</div>
						<Button type="button" variant="outline" size="xs" disabled={removing === connection.id} onClick={() => void disconnect(connection.id)}>
							{removing === connection.id ? "Disconnecting…" : "Disconnect"}
						</Button>
					</div>
				))}
			</div>
			{error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
		</div>
	);
}
