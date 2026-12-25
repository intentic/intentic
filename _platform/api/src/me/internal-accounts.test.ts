import { internalAccountMatcher } from "./internal-accounts.js";

/* WHICH ACCOUNTS ARE THE TEAM'S: case and spacing in the config never decide it, and a domain matches itself only, never
 * a longer name ending in it. */
const internal = internalAccountMatcher({
    admin: { emails: ` Owner@Example.com , ops@example.com` },
    hosted: { canaryEmail: `canary@probe.test` },
    telemetry: { internalAccounts: `qa@tester.dev, @Team.Example ,, @` },
});

it.each([
    [`owner@example.com`, true],
    [`OPS@example.com`, true],
    [`canary@probe.test`, true],
    [`qa@tester.dev`, true],
    [`ANYONE@TEAM.EXAMPLE`, true],
    [`someone@example.com`, false],
    [`other@tester.dev`, false],
    [`someone@notteam.example`, false],
    [`someone@sub.team.example`, false],
    // An empty entry never matches an address without one.
    [``, false],
])(`%s is the team's: %p`, (email, answer) => {
    expect(internal(email)).toBe(answer);
});
