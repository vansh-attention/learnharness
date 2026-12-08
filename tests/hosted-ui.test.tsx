/**
 * Hosted-only UI rules from the 2026-12-08 security fixes:
 * - The MCP consent card leads with where access really goes, marks
 *   self-registered (DCR) apps "Unverified" with no logo, and shows a
 *   verified host and logo only for apps identified by URL (CIMD).
 * - The shared worker-request cap is the server's: the Settings control is
 *   hidden in hosted mode.
 */
import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToString } from "react-dom/server";
import { ConnectCardView } from "../components/connect-card.tsx";
import { HostedProvider } from "../components/hosted-context.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { AgentSection } from "../components/settings/agent-section.tsx";

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("MCP consent card", () => {
	it("marks a self-registered app as unverified, shows where access goes, and drops its claimed logo", () => {
		const html = renderToString(<ConnectCardView productName="Study" clientId="kGqTuNfHWoSMzwbBJOtgShdtfGEokiyO"
			client={{ client_name: "Claude", logo_uri: "https://evil.example/claude-logo.png" }} redirectUri="https://evil.example/cb" />);
		const visible = text(html);
		assert.match(visible, /Connect an app to Study\?/);
		assert.match(visible, /Unverified app It calls itself Claude ?\./);
		assert.match(visible, /Access goes to evil\.example/);
		assert.match(visible, /This app will be able to read/);
		assert.doesNotMatch(visible, /Verified:/);
		assert.doesNotMatch(html, /<img/, "a self-registered app's logo is not shown");
	});

	it("names a verified-by-URL app and shows its host and logo", () => {
		const html = renderToString(<ConnectCardView productName="Study" clientId="https://claude.ai/oauth/mcp-oauth-client-metadata"
			client={{ client_name: "Claude", logo_uri: "https://claude.ai/logo.png" }} redirectUri="https://claude.ai/api/mcp/auth_callback" />);
		const visible = text(html);
		assert.match(visible, /Connect Claude to Study\?/);
		assert.match(visible, /Verified: claude\.ai/);
		assert.match(visible, /Access goes to claude\.ai/);
		assert.doesNotMatch(visible, /Unverified/);
		assert.match(html, /<img[^>]+src="https:\/\/claude\.ai\/logo\.png"/);
	});

	it("says when access goes to an app on this computer", () => {
		const visible = text(renderToString(<ConnectCardView productName="Study" clientId="abc" client={null} redirectUri="http://127.0.0.1:53111/callback" />));
		assert.match(visible, /Access goes to 127\.0\.0\.1:53111 \(an app on this computer\)/);
		assert.match(visible, /Unverified app/);
	});
});

describe("worker-request cap setting", () => {
	const render = (hosted: boolean) => renderToString(
		<HostedProvider value={hosted}>
			<InteractionLayersProvider>
				<AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined}
					onSectionChange={() => true} onModelsChange={() => true} onCompactionChange={() => true} />
			</InteractionLayersProvider>
		</HostedProvider>,
	);

	it("is shown locally and hidden on the hosted site", () => {
		assert.match(render(false), /data-testid="worker-request-concurrency-row"/);
		assert.doesNotMatch(render(true), /data-testid="worker-request-concurrency-row"/);
	});
});
