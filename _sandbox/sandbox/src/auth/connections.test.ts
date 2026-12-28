import { createAuthConnections, holderOf } from "./connections.js";
import { type KeyActor, OWNER_REACH, toolActor } from "./actor.js";

const caller = (email: string) => ({ email, tier: "maintainer" as const });
const token = (id: string, runAs?: string): KeyActor => ({
    kind: "key",
    id,
    label: `ci ${id}`,
    scope: "read",
    reach: OWNER_REACH,
    ...(runAs === undefined ? {} : { runAs }),
});

// Six transports over five holders, one of them a key that acts as a bot; what each revocation closed, by name, each at most once.
const opened = () => {
    const connections = createAuthConnections();
    const closed: string[] = [];
    const open = (name: string, holder: Parameters<typeof connections.register>[0]) => connections.register(holder, () => closed.push(name));
    open("member", caller("Member@Example.com"));
    open("member's second", caller("member@example.com"));
    open("other", caller("other@example.com"));
    // A token id shaped like an email still never matches a member's revocation.
    open("token", token("member@example.com"));
    open("other token", token("tok-2"));
    open("bot's token", token("tok-3", "helper"));
    // The owner's own tools are held by nobody a revocation could name.
    open("panel", holderOf(toolActor("panel")));
    const heard: (string | undefined)[] = [];
    return { connections, closed, heard, stop: connections.onRevoke((email) => heard.push(email)) };
};

test("a member's revocation closes that member's transports and every bot's, which may act for them, whatever case names them, and is heard", () => {
    const { connections, closed, heard, stop } = opened();
    connections.revoke("MEMBER@example.com");
    connections.revoke("member@example.com");
    expect(closed).toEqual(["member", "member's second", "bot's token"]);
    expect(heard).toEqual(["member@example.com", "member@example.com"]);
    stop();
    connections.revoke("other@example.com");
    expect(heard).toHaveLength(2);
});

// netd's terminals are members' only, so a token's revocation is not relayed.
test("a control token's revocation closes its transports alone and is not heard", () => {
    const { connections, closed, heard } = opened();
    connections.revokeControl("member@example.com");
    expect(closed).toEqual(["token"]);
    expect(heard).toEqual([]);
});

test("a change to a bot closes the transports of the keys that act as one, and no other", () => {
    const { connections, closed, heard } = opened();
    connections.revokeBots();
    expect(closed).toEqual(["bot's token"]);
    expect(heard).toEqual([]);
});

test("the sandbox-wide revocation closes everything still live, once", () => {
    const { connections, closed, heard } = opened();
    connections.register(caller("gone@example.com"), () => closed.push("gone"))();
    connections.revoke();
    connections.revoke();
    expect(closed).toEqual(["member", "member's second", "other", "token", "other token", "bot's token"]);
    expect(heard).toEqual([undefined, undefined]);
});
