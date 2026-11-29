import { createRequire } from "node:module";
import type { RequestError } from "@agentclientprotocol/sdk/unstable";
import { z } from "zod";

// Devin's CLI refuses session/load for a session its store lacks with its own -32016 "Session not found", tagging the
// error's data with the kind instead of using the protocol's resource_not_found code.
const DevinSessionNotFound = z.object({ "cognition.ai/errorKind": z.literal("session_not_found") });

// Whether a session/load refusal says the agent has no such session, the one refusal that retires a chat's session id:
// the protocol's resource_not_found, or the kind Devin's CLI names it by.
// The SDK is required here rather than imported: a refusal to judge means a connection has loaded it already, where a
// static import put its 2,391 generated schemas into every process importing this file (the daemon, at boot).
export const sessionMissing = (error: RequestError): boolean => {
    // SAFETY: require returns the entry's module namespace, the value a static import of it is typed as.
    const sdk = createRequire(import.meta.url)("@agentclientprotocol/sdk/unstable") as typeof import("@agentclientprotocol/sdk/unstable");
    return error.code === sdk.RequestError.resourceNotFound().code || DevinSessionNotFound.safeParse(error.data).success;
};
