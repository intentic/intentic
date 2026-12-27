import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { opt } from "../../opt.js";
import { grokUnread, grokUsageFromPayload } from "../../usage/grok/grok-usage.js";
import { identityIn } from "../vendor-cli/vendor-cli-identity.js";
import { deviceCodeOf } from "../vendor-cli/vendor-cli-login.js";
import type { CliHeldAccess, VendorCli } from "../vendor-cli/vendor-cli.js";

// xAI's Grok Build CLI (`grok`, Apache-2.0 source at xai-org/grok-build) as the `grok` provider's `vendor` loop. Read off
// 1.0.52 and its source:
// - `grok login --device-auth` runs the device-code flow against accounts.x.ai, prints the page and code on stdout,
//   polls, and writes its session tokens to `$GROK_HOME/auth.json`, which it refreshes itself. xAI decides which
//   accounts may sign in (SuperGrok, X Premium); an account it turns away fails the login with xAI's own sentence.
// - `grok agent stdio` serves ACP from the same home: it signs itself in with the cached token at initialize, offers a
//   `model` option and a `thought_level` option per model, the modes `default`/`plan`/`ask`, session list/load/resume/
//   close, and http/sse MCP.
// - `_x.ai/billing` on that connection answers what the CLI's own `/usage` shows (1.0.116); ACP's leading underscore marks
//   an extension, and without it the method is unknown.
// `--no-leader` keeps each account's process its own: in leader mode clients share one backend process, and with it one
// sign-in.
// - GROK_AUTH_PROVIDER_COMMAND names a command that prints an access token (and its `expires_in` and `issuer`), run with
//   `sh -c`: at `authenticate` in a home with no sign-in, five minutes before the token ends, and when xAI turns one down
//   more than two minutes old. A token whose issuer is xAI's own is a session like its own login's. Tried on 1.0.116 with
//   a SuperGrok sign-in's access token in an empty home: the same models, a turn, and `/usage` (2026-12-27).
// - GROK_AUTH_EARLY_INVALIDATION_SECS is how long before its end a token counts as over, which the CLI then renews as it
//   answers `initialize`. A sign-in xAI turned down for good leaves auth.json.

// auth.json: one entry per place signed in to, of which only what a lent token needs is read.
const SignInsSchema = z.record(z.string(), z.object({ key: z.string().min(1), expires_at: z.string(), oidc_issuer: z.string().optional() }).optional().catch(undefined));

const heldAccess = async (home: string): Promise<CliHeldAccess | undefined> => {
    const text = await readFile(join(home, "auth.json"), "utf8").catch(undefinedIfMissing);
    const entries = Object.values((text === undefined ? undefined : parseJsonWith(text, SignInsSchema)) ?? {});
    return entries
        .flatMap((entry) => {
            const expiresAt = entry === undefined ? Number.NaN : Date.parse(entry.expires_at);
            return entry === undefined || Number.isNaN(expiresAt) ? [] : [{ token: entry.key, expiresAt, ...opt("issuer", entry.oidc_issuer) }];
        })
        .toSorted((a, b) => b.expiresAt - a.expiresAt)[0];
};

// Past what the token has left, so the CLI counts it as over; short of a new one's life, which would be renewed again.
const RENEWAL_MARGIN_SECONDS = 5;

const launchIn = (binary: string, home: string) => ({
    argv: [binary, "agent", "--no-leader", "stdio"],
    // GROK_DISABLE_AUTOUPDATER: the engine store's pin is the version that runs.
    env: { GROK_HOME: home, GROK_DISABLE_AUTOUPDATER: "1" },
});

export const GROK_BUILD: VendorCli = {
    provider: "grok",
    name: "Grok Build",
    runtime: "grok-build",
    engine: "grok-build",
    door: "grok-build",
    authDir: "grok-build",
    launch: (binary, home) => ({
        ...launchIn(binary, home),
        // What it says beyond ACP (its subagents, background tasks, and its ask-user tool's `_x.ai/ask_user_question`,
        // answered on the question card) is read by its dialect (@intentic/acp-events dialects/grok.ts).
        dialect: "grok",
    }),
    login: {
        argv: (binary) => [binary, "login", "--device-auth"],
        env: (home) => ({ GROK_HOME: home, GROK_DISABLE_AUTOUPDATER: "1" }),
        deviceCode: deviceCodeOf,
    },
    identity: (home) => identityIn([join(home, "auth.json")]),
    usage: {
        method: "_x.ai/billing",
        endpoint: "grok:x.ai/billing",
        parse: (answer) => grokUsageFromPayload(answer),
        unread: (answer) => grokUnread(answer),
    },
    lending: {
        held: heldAccess,
        renewal: (binary, home, leftMs) => {
            const { argv, env } = launchIn(binary, home);
            return { argv, env: { ...env, GROK_AUTH_EARLY_INVALIDATION_SECS: String(Math.max(0, Math.ceil(leftMs / 1000)) + RENEWAL_MARGIN_SECONDS) } };
        },
        // The method it advertises first is its own cached token where it has one, else the command.
        borrowed: (launch, command) => ({ ...launch, env: { ...launch.env, GROK_AUTH_PROVIDER_COMMAND: command }, authenticate: { meta: {} } }),
    },
};
