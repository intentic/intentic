import { ReadRestartIntentSchema, type RestartIntent } from "./restart-intent.js";

// The one schema every writer of /history/logs/restart-intent.json is held to; the daemon's golden/host-files.json carries its
// enumerations and an example for ic's Rust and the keeper's test to read back (host-files.test.ts).

const intent: RestartIntent = {
    at: "2026-10-05T22:45:30.000Z",
    by: "keeper",
    host: "rog",
    side: "wsl",
    action: "restart",
    reason: "the sandbox's /health stopped answering",
    checks: ["health"],
};

// A writer newer than the daemon reading it: still an intent, in the words it used.
test("the daemon reads what a newer writer names, and only an unreadable moment or a missing reason is no intent", () => {
    const newer = { at: intent.at, by: "netd", side: "macos", action: "kill", reason: "stuck" };
    expect(ReadRestartIntentSchema.parse(newer)).toEqual(newer);
    expect(ReadRestartIntentSchema.safeParse({ ...newer, at: "yesterday" }).success).toBe(false);
    expect(ReadRestartIntentSchema.safeParse({ at: intent.at, by: "", action: "kill", reason: "x" }).success).toBe(false);
});
