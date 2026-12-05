import {
    HARNESS_PROFILE_SETTINGS,
    type HarnessProfile,
    type HarnessProfileFacts,
    isLocalModelServer,
} from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { TurnSpec } from "../../providers/agent-request.js";

/* A MODEL ON THE OWNER'S OWN HARDWARE READS SLOWLY (2026-12-05).

   A server on a CPU or a small GPU reads a prompt at 50 to 300 tokens a second, so a long one takes minutes before its
   first token. Every timeout a turn passes through was sized for a cloud API, and they read that wait as an outage: the
   Claude Code CLI dropped the request and sent it again after about six minutes of silence, the OpenCode routes after
   100 seconds, the daemon's own watchdogs after two minutes (OpenCode, Muse, Pi) or fifteen (the stall guard), and the
   watchdog coded what it ended `provider-outage`, which re-ran the turn on backoff into the same wait. One sandbox's
   ledger had a local turn fail after 457 seconds and two cancelled with nothing said. A turn on local timeouts gets
   LOCAL_FIRST_TOKEN_MS from each loop to its first token and as its idle window after, the daemon's watchdogs stand back
   to LOCAL_SILENCE_MS so the loop's own retry speaks first, and silence past that is not called an outage. A server that
   is down still fails as fast as before: a refused connection or a 5xx is an answer, not silence. */

/** How long a local server may take to its first token, and to each later one: the lean profile's row, 15 minutes. */
export const LOCAL_FIRST_TOKEN_MS = HARNESS_PROFILE_SETTINGS.lean.firstTokenTimeoutMs ?? 15 * 60_000;

/**
 * The daemon's own silence limit on a turn with local timeouts (the vendor loops' watchdog, the stall guard): past the
 * loop's own request timeouts, so a request the loop gave up on is the loop's to retry in-turn before the daemon ends it.
 */
export const LOCAL_SILENCE_MS = LOCAL_FIRST_TOKEN_MS + 5 * 60_000;

/**
 * Whether a turn runs on local timeouts: its profile's row says so (lean), or the server that serves it is the sandbox's
 * own llama-server or one on this machine or its network (isLocalModelServer), whatever profile an override chose.
 * Undefined is a cloud API's timeouts.
 */
export const turnTimeoutsOf = (profile: HarnessProfile | undefined, endpoint: HarnessProfileFacts["endpoint"]): TurnSpec["timeouts"] =>
    HARNESS_PROFILE_SETTINGS[profile ?? "strong"].timeouts === "local" ||
    endpoint?.managed === true ||
    (endpoint !== undefined && isLocalModelServer(endpoint.baseUrl))
        ? "local"
        : undefined;

/**
 * The Claude Code CLI's env on local timeouts, read out of the bundled CLI (Agent SDK 0.3.337) and measured against a
 * server that held its reply's headers, as the translator does until the model's first token:
 *
 * - `API_TIMEOUT_MS`, the API client's request timeout up to the response's headers (600,000 by default).
 * - `CLAUDE_STREAM_IDLE_TIMEOUT_MS`, the CLI's stream watchdog (300,000 by default, and its floor), which above 300,000
 *   also raises the fetch's own idle timer (up to 1,800,000). With neither set the CLI dropped a request whose headers
 *   had not come after 363 seconds and sent it again, from the start.
 *
 * Neither touches a refused connection or a 5xx, which the CLI retries on its own backoff as before.
 */
export const localTimeoutEnv = (timeouts: TurnSpec["timeouts"]): Record<string, string> =>
    timeouts === "local" ? { API_TIMEOUT_MS: String(LOCAL_FIRST_TOKEN_MS), CLAUDE_STREAM_IDLE_TIMEOUT_MS: String(LOCAL_FIRST_TOKEN_MS) } : {};
