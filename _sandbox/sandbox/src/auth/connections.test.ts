import { createAuthConnections } from "./connections.js";
import type { ControlPrincipal } from "./principal.js";

const caller = (email: string) => ({ email, tier: "maintainer" as const });
const token = (id: string): ControlPrincipal => ({ kind: "control", id, label: `ci ${id}`, scope: "read" });

// Five transports over three holders; what each revocation closed, by name, each at most once.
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
    const heard: (string | undefined)[] = [];
    return { connections, closed, heard, stop: connections.onRevoke((email) => heard.push(email)) };
};

test("a member's revocation closes that member's transports alone, whatever case names them, and is heard", () => {
    const { connections, closed, heard, stop } = opened();
    connections.revoke("MEMBER@example.com");
    connections.revoke("member@example.com");
    expect(closed).toEqual(["member", "member's second"]);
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

test("the sandbox-wide revocation closes everything still live, once", () => {
    const { connections, closed, heard } = opened();
    connections.register(caller("gone@example.com"), () => closed.push("gone"))();
    connections.revoke();
    connections.revoke();
    expect(closed).toEqual(["member", "member's second", "other", "token", "other token"]);
    expect(heard).toEqual([undefined, undefined]);
});
