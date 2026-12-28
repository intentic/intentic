import type { GatewayCtx } from "@intentic/connector-runtime";
import { EVENTS_ROUTE, socketModeAsleepNotice } from "./app-manifest.js";
import { tellOnce } from "./told-once.js";

// (2026-11-27) A Slack app set up before HTTP mode, on a sandbox the platform hosts, keeps Socket Mode until its card
// holds the app's signing secret (mode.ts), so it goes on answering while the sandbox is awake; its owner is told so
// once, with the way to have it answer while the sandbox sleeps too.

// The apps already told, on a sandbox the platform hosts, that Socket Mode only answers while it is awake: digests of
// their app-level tokens, so it is said once per app rather than at every wake.
export const TOLD_FILE = "socket-mode-told.json";

// Says once that an app on Socket Mode only answers while this hosted sandbox is awake, with the one step that switches
// it and a link that creates an app already switched.
export const tellSocketModeAsleep = (ctx: GatewayCtx, appToken: string): Promise<void> =>
    tellOnce(ctx, TOLD_FILE, appToken, async () => socketModeAsleepNotice(await ctx.api.sleep.wakeUrl(EVENTS_ROUTE)));
