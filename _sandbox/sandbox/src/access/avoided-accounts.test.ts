import { type AvoidEntry, avoidedAccountsOf, avoids } from "./avoided-accounts.js";

const chain: Record<string, AvoidEntry> = {
    lead: { postures: { avoidAccounts: ["claude:main"] }, identity: { startedBy: "ada@example.com" } },
    child: { postures: {}, identity: { startedBy: "agent:lead" } },
    grandchild: { postures: { avoidAccounts: ["codex"] }, identity: { startedBy: "agent:child" } },
    a: { postures: { avoidAccounts: ["claude:a"] }, identity: { startedBy: "agent:b" } },
    b: { postures: { avoidAccounts: ["claude:b"] }, identity: { startedBy: "agent:a" } },
};
const avoided = (...args: [string | undefined, Parameters<typeof avoidedAccountsOf>[2]?]) => [...avoidedAccountsOf((id) => chain[id], ...args)];

test("a conversation keeps off what it lists and what every conversation up its starters lists", () => {
    expect(avoided("lead")).toEqual(["claude:main"]);
    expect(avoided("child")).toEqual(["claude:main"]);
    expect(avoided("grandchild")).toEqual(["codex", "claude:main"]);
    expect(avoided("a")).toEqual(["claude:a", "claude:b"]);
    expect(avoided(undefined)).toEqual([]);
});

test("one not opened yet keeps off what its opening turn says, and what its starter does", () => {
    expect(avoided("new", { startedBy: "agent:child", avoid: ["claude:spare"] })).toEqual(["claude:spare", "claude:main"]);
    // Once it is on record, its record is the answer.
    expect(avoided("child", { startedBy: "agent:a", avoid: ["claude:spare"] })).toEqual(["claude:main"]);
});

test("a list names one account, or a whole provider", () => {
    const list = new Set(["claude:main", "codex"]);
    expect([avoids(list, "claude", "main"), avoids(list, "claude", "spare"), avoids(list, "claude", undefined)]).toEqual([true, false, false]);
    expect([avoids(list, "codex", "any"), avoids(list, "codex", undefined)]).toEqual([true, true]);
});
