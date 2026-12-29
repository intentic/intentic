import { z } from "zod";

// The handshake on /system/hosts/connect, the one message on this socket that isn't oRPC. Proving whose socket it is
// can't itself be an oRPC call, so the machine's first frame is plain JSON; the daemon verifies it and only then
// attaches the typed link. Anything before that link exists is this frame or a closed socket.

/* HOW OFTEN THIS DOOR PINGS A CONNECTED MACHINE, read by both sides of the socket. */
export const HOST_HEARTBEAT_MS = 30_000;

export const HostHelloSchema = z.object({
    type: z.literal("hello"),
    // Sent in the first frame, never the URL (a WebSocket has no headers, and a URL gets logged everywhere).
    token: z.string(),
    // The build the machine runs, surfaced so an old binary is visible rather than mysteriously missing a tool.
    version: z.string(),
});
export type HostHello = z.infer<typeof HostHelloSchema>;

// The URL the machine's agent dials, given the sandbox's public URL. Carries no credential (the token rides the hello
// frame); one place builds it, so the agent and the daemon route can't disagree.
export const hostConnectUrl = (sandboxUrl: string): string => `${sandboxUrl.replace(/^http/, "ws").replace(/\/$/, "")}/system/hosts/connect`;

// Where a connected machine tells its sandbox that Passwords shares changed (2026-10-20), bearer-authenticated.
export const hostKeyringChangedUrl = (sandboxUrl: string): string => `${sandboxUrl.replace(/\/$/, "")}/system/hosts/keyring-changed`;

// Where a machine tells its sandbox it is leaving on purpose, just before it unlinks (2026-12-09), bearer-authenticated
// by the link token it is about to drop. The body is schemas/hosts.ts HostLeftSchema: what goes, and why.
export const hostLeavingUrl = (sandboxUrl: string): string => `${sandboxUrl.replace(/\/$/, "")}/system/hosts/leaving`;

// Where a computer on Intentic OS asks how far its sandbox has its usage figures (GET) and hands over what came since
// (POST), bearer-authenticated by the link token (2026-12-28). The bodies are schemas/os-usage-report.ts.
export const hostOsUsageUrl = (sandboxUrl: string): string => `${sandboxUrl.replace(/\/$/, "")}/system/hosts/os-usage`;
