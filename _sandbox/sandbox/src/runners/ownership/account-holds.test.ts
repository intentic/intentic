import { lastLentToRunner, lentToRunner } from "./account-holds.js";

/* The token a runner's turn was refused on is the one last lent there, per runner and account, for the auth re-run. */

test("the token last lent to a runner for an account is the one remembered, apart from other runners and accounts", () => {
    lentToRunner("r1", "acct", "t1");
    lentToRunner("r1", "acct", "t2");
    lentToRunner("r1", "other", "o1");
    lentToRunner("r2", "acct", "u1");
    expect(lastLentToRunner("r1", "acct")).toBe("t2");
    expect(lastLentToRunner("r1", "other")).toBe("o1");
    expect(lastLentToRunner("r2", "acct")).toBe("u1");
    expect(lastLentToRunner("r3", "acct")).toBeUndefined();
});
