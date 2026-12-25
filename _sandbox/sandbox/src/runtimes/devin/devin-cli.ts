import { engineMissing } from "../../agent/providers/provider-module.js";
import { ensureEngineBinary } from "../../engines/engine-install.js";
import { engineBinary } from "../../engines/engine-resolve.js";
import type { AcpLaunch } from "../acp/acp-spawn.js";

// Devin's CLI is closed source with no redistribution grant, so no published image carries it: Connect installs the
// pack's pin into the engine store, and the owner's own overlay bakes it once an account is on disk (devin-provider.ts
// `packs`). Resolved through the engine store first, then the image's PATH, where the pack links it.

export const DEVIN_CLI_MISSING = engineMissing("Devin's CLI", "Devin");

// The binary a Devin process runs, or undefined when neither the store nor the image has one: an ordinary state that
// every caller reads as DEVIN_CLI_MISSING.
export const devinCli = (): Promise<string | undefined> => engineBinary("devin");

export const ensureDevinCli = (): Promise<string> => ensureEngineBinary("devin", "Devin's CLI");

// The ACP pool's id for one account's process. One process per account: its sign-in is the process's identity, and the
// pool respawns a process whose launch changed, so a reconnected key reaches the next turn.
export const devinAgentId = (accountId: string): string => `devin:${accountId}`;

// `devin acp`, signed in over the protocol (the key rides `authenticate`'s `_meta.api_key`, which Devin's CLI reads),
// never through WINDSURF_API_KEY: every command the agent runs would inherit an env var. Its sessions database goes to
// `sessionsDir` (DEVIN_SESSIONS_DIR), beside the accounts in the auth root: the CLI's default, ~/.local/share/devin/cli,
// is the container's own disk, which a rebuild wipes, and every chat's session/load then fails. One directory for every
// account's process, so a conversation resumes on any process of this sandbox.
export const devinLaunch = (binary: string, apiKey: string, sessionsDir: string): AcpLaunch => ({
    argv: [binary, "acp"],
    env: { DEVIN_SESSIONS_DIR: sessionsDir },
    authenticate: { meta: { api_key: apiKey } },
});
