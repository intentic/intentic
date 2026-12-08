import { adminRunsFacts, adminRunsLines } from "./admin-ready.js";
import { adminRunFailure } from "./admin-run.js";

/* Whether an administrator run could happen here, as the agent tells the sandbox before anyone is asked (2026-12-08):
   six owners approved a card only for the device to refuse a minute later because the lock screen and admin prompts
   service was not set up. What the service's status says decides it; what it does not say is left to the run. */

const SANDBOX = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw";
const OTHER = "Q2xhdWRlIHdhcyBoZXJlIGJ1dCBub3QgdGhpcyBrZXk";

test("no service, or one from before administrator runs, bars every run with the owner step a refused run gives", () => {
    const missing = adminRunsFacts({ installed: false }, SANDBOX);
    expect(missing).toMatchObject({ available: false, reason: "not-installed" });
    // The same sentence the agent reads after a refused run, so the card never stands between them.
    expect(adminRunFailure({ ran: false, reason: "not-installed", error: "" })).toBe(`Not run: r${missing?.text?.slice(1) ?? ""}`);
    expect(missing?.text).toContain("Remote access");
    expect(adminRunsFacts({ installed: true, adminRuns: false, keys: 1, pinnedKeys: [SANDBOX] }, SANDBOX)).toMatchObject({ available: false, reason: "outdated" });
});

test("a service that pins no key, or only other sandboxes', does not trust this one", () => {
    expect(adminRunsFacts({ installed: true, adminRuns: true, keys: 0, pinnedKeys: [] }, undefined)).toMatchObject({ available: false, reason: "untrusted" });
    // A remoted too old to list its keys still counts them.
    expect(adminRunsFacts({ installed: true, adminRuns: true, keys: 0 }, SANDBOX)).toMatchObject({ available: false, reason: "untrusted" });
    const elsewhere = adminRunsFacts({ installed: true, adminRuns: true, keys: 1, pinnedKeys: [OTHER] }, SANDBOX);
    expect(elsewhere).toMatchObject({ available: false, reason: "untrusted" });
    expect(elsewhere?.text).toContain("does not know this sandbox's key");
});

test("a service that pins this sandbox's key is available, and what cannot be told is not held against it", () => {
    expect(adminRunsFacts({ installed: true, adminRuns: true, keys: 2, pinnedKeys: [OTHER, SANDBOX] }, SANDBOX)).toEqual({ available: true });
    // The sandbox's key could not be fetched, or remoted does not list the keys: trust is the run's to find out.
    expect(adminRunsFacts({ installed: true, adminRuns: true, keys: 1, pinnedKeys: [OTHER] }, undefined)).toEqual({ available: true });
    expect(adminRunsFacts({ installed: true, adminRuns: true, keys: 1 }, SANDBOX)).toEqual({ available: true });
    expect(adminRunsFacts({ installed: true }, SANDBOX)).toEqual({ available: true });
    // No status at all says nothing, and the sandbox then asks the owner as it always did.
    expect(adminRunsFacts(undefined, SANDBOX)).toBeUndefined();
});

test("describe says up front that an administrator run cannot happen, and why, and nothing where it can", () => {
    const [line] = adminRunsLines(adminRunsFacts({ installed: false }, SANDBOX));
    expect(line).toMatch(/^Running commands as administrator \(run_command's admin\): not possible on this computer yet/u);
    expect(line).toContain("lock screen and admin prompts service, which is not set up on this computer");
    expect(adminRunsLines({ available: true })).toEqual([]);
    expect(adminRunsLines(undefined)).toEqual([]);
});
