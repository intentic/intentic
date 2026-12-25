import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { boundExitId } from "./browser-exit.js";
import { profileOwner } from "./session-store.js";

// Exit belongs to whoever owns the Chromium profile, never to an account inside somebody else's: an identity's accounts
// share one profile, so two exits for two accounts in it would have one signed-in session appear from two countries at
// once.

const identity = (id: string, exit?: string): Capability =>
    ({ id, kind: "identity", config: { email: `${id}@example.com`, openAccounts: "off", ...(exit === undefined ? {} : { exit }) } }) as Capability;
const account = (id: string, config: Record<string, string>): Capability =>
    ({ id, kind: "browser", config: { platform: "reddit", ...config } }) as Capability;

test("an account signed in through an identity browses from the identity's exit, one of its own from its own", () => {
    const linked = account("reddit-work", { identity: "work", exit: "berlin" });
    const solo = account("reddit-solo", { exit: "berlin" });
    const capabilities = [identity("work", "osaka"), linked, solo, account("plain", {})];
    expect(boundExitId(capabilities, profileOwner(linked))).toBe("osaka");
    expect(boundExitId(capabilities, profileOwner(solo))).toBe("berlin");
    // The linked account's own field is inert, whether or not its identity names an exit.
    expect(boundExitId([identity("work"), linked], profileOwner(linked))).toBeUndefined();
    expect(boundExitId([identity("work"), linked], "reddit-work")).toBeUndefined();
    expect(boundExitId(capabilities, "plain")).toBeUndefined();
});
