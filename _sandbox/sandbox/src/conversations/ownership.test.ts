import { assignVerdict, fenceVerdict, isMemberAddress } from "./ownership.js";

// Who may move a conversation, and how far its fence follows it.

const owned = { email: "ania@example.com", name: "Ania", since: 1 };

test("unowned is anyone's to claim, its owner hands it over, a maintainer or the sandbox owner reassigns, and a collaborator is refused, told whose it is", () => {
    const bob = "bob@example.com";
    expect(assignVerdict(undefined, { email: bob, tier: "collaborator" })).toEqual({ kind: "ok" });
    // Addresses compare folded.
    expect(assignVerdict(owned, { email: "Ania@Example.com", tier: "collaborator" })).toEqual({ kind: "ok" });
    expect(assignVerdict(owned, { email: bob, tier: "maintainer" })).toEqual({ kind: "ok" });
    expect(assignVerdict(owned, { email: bob, tier: "owner" })).toEqual({ kind: "ok" });
    expect(assignVerdict(owned, { email: bob, tier: "collaborator" })).toEqual({ kind: "forbidden", message: expect.stringContaining("Ania's") });
});

test("an owner must sign in here: the sandbox owner or a listed member, folded", () => {
    const members = [{ email: "bob@example.com" }];
    expect(isMemberAddress("Bob@example.com", "root@example.com", members)).toBe(true);
    expect(isMemberAddress("ROOT@example.com", "root@example.com", members)).toBe(true);
    expect(isMemberAddress("stranger@example.com", "root@example.com", members)).toBe(false);
    expect(isMemberAddress("root@example.com", undefined, [])).toBe(false);
});

// Assignment is the one route that can hand a conversation to somebody who could not have started it, so without
// this it is the way around every other narrowing: a fenced member cannot read `finance/`, but an unfenced
// colleague's conversation about it, handed over, is that folder in prose.
test("work stays behind the fence when it changes hands", () => {
    expect(fenceVerdict(["support"], ["support", "finance"], "fay@example.com")).toEqual({ kind: "ok" });
    // Unfenced holders cover everything; the sandbox owner is on no roster row and reaches here as `undefined`.
    expect(fenceVerdict(["support"], undefined, "ada@example.com")).toEqual({ kind: "ok" });
    // Narrowing is always allowed: the conversation keeps its own fence when it moves, so a wider holder changes
    // nothing about what it may touch.
    expect(fenceVerdict(undefined, undefined, "ada@example.com")).toEqual({ kind: "ok" });
});

test("a conversation wider than the member, or fenced to nothing, is refused to one who holds a fence", () => {
    expect(fenceVerdict(["finance"], ["support"], "fay@example.com").kind).toBe("forbidden");
    expect(fenceVerdict(undefined, ["support"], "fay@example.com").kind).toBe("forbidden");
});
