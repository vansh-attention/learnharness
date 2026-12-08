"use client";
/**
 * HOSTED MODE flag for client components (STUDY_HOSTED=1, 2026-12-08). Only
 * the server knows it is the public multi-user build; the root layout passes
 * it down here so UI that cannot work there (subscriptions, the Claude Code
 * CLI) is not shown at all. Default false: desktop and local are unchanged.
 * This is presentation only — the server refuses those features itself.
 */
import { createContext, useContext } from "react";

const HostedContext = createContext(false);
const McpContext = createContext(false);

/** `mcp`: the Study MCP server is on (hosted + STUDY_MCP=1, 2026-12-08). */
export function HostedProvider({ value, mcp = false, children }: { value: boolean; mcp?: boolean; children: React.ReactNode }) {
	return (
		<HostedContext.Provider value={value}>
			<McpContext.Provider value={value && mcp}>{children}</McpContext.Provider>
		</HostedContext.Provider>
	);
}

/** True on the hosted (multi-user) site. */
export function useHosted(): boolean {
	return useContext(HostedContext);
}

/** True when users can connect their own Claude to this site (MCP). */
export function useMcpEnabled(): boolean {
	return useContext(McpContext);
}
