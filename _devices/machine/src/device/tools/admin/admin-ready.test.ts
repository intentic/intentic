import type { AdminService } from "../../remote/remoted-service.js";
import { adminRunsFacts } from "./admin-ready.js";

/* Whether an administrator run could happen here, as the agent tells the sandbox before anyone is asked (2026-12-08):
   six owners approved a card only for the device to refuse a minute later because the lock screen and admin prompts
   service was not set up. What the service's status says decides it; what it does not say is left to the run. */

const SANDBOX = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw";
const OTHER = "Q2xhdWRlIHdhcyBoZXJlIGJ1dCBub3QgdGhpcyBrZXk";

test.each<[string, AdminService | undefined, string | undefined, string | undefined]>([
    ["no service", { installed: false }, SANDBOX, "not-installed"],
    ["a service from before administrator runs", { installed: true, adminRuns: false, keys: 1, pinnedKeys: [SANDBOX] }, SANDBOX, "outdated"],
    ["a service that pins no key", { installed: true, adminRuns: true, keys: 0, pinnedKeys: [] }, undefined, "untrusted"],
    // A remoted too old to list its keys still counts them.
    ["one that lists none and counts none", { installed: true, adminRuns: true, keys: 0 }, SANDBOX, "untrusted"],
    ["one that pins only another sandbox's", { installed: true, adminRuns: true, keys: 1, pinnedKeys: [OTHER] }, SANDBOX, "untrusted"],
    ["one that pins this sandbox's", { installed: true, adminRuns: true, keys: 2, pinnedKeys: [OTHER, SANDBOX] }, SANDBOX, undefined],
    // The sandbox's key could not be fetched, or remoted does not list the keys: trust is the run's to find out.
    ["a sandbox whose key is not known", { installed: true, adminRuns: true, keys: 1, pinnedKeys: [OTHER] }, undefined, undefined],
    ["one that counts a key it does not list", { installed: true, adminRuns: true, keys: 1 }, SANDBOX, undefined],
])("%s", (_what, service, key, reason) => {
    expect(adminRunsFacts(service, key)).toEqual(reason === undefined ? { available: true } : expect.objectContaining({ available: false, reason }));
});

test("no status at all says nothing, and the sandbox asks the owner as it always did", () => {
    expect(adminRunsFacts(undefined, SANDBOX)).toBeUndefined();
});
