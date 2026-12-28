import type { ActivityEvent, ActivityStatus } from "@intentic/sandbox-contract/schemas/activity";
import type { Provenance } from "../auth/fleet-scope.js";
import { activityScope, resolveConnections } from "./activity.routes.js";
import { OWNER_REACH, type Reach } from "../auth/actor.js";

type Conn = ActivityStatus["connections"][number];
const conn = (gateway: Conn["gateway"], capabilityId = "discord"): Conn => ({ capabilityId, provider: "discord", gateway });
const ERROR = "Discord rejected the bot token: check the capability's botToken";

// Idle is a gateway deliberately not connecting: no login was attempted, so no card carries an error. Otherwise only a
// connection that is down carries it, never one that has come back since.
test("the last login error rides only a connection that is down, and none while nothing listens", () => {
    const connections = [conn("disconnected"), conn("ready", "d2"), conn("connecting", "d3")];
    expect(resolveConnections(connections, false, ERROR)).toStrictEqual([{ ...conn("disconnected"), lastError: ERROR }, conn("ready", "d2"), conn("connecting", "d3")]);
    expect(resolveConnections(connections, true, ERROR)).toStrictEqual([conn("idle"), conn("idle", "d2"), conn("idle", "d3")]);
    // Absent, not present-and-undefined: the browser renders the key's presence.
    expect(resolveConnections(connections, false, undefined)).toStrictEqual(connections);
});

// The conversations are one guest's own, one fenced to the finance area, and one started by somebody unfenced. A prompt
// belongs to the conversation that carried it, and an entry tied to none is the managers'.
const CONVERSATIONS = new Map<string, Provenance>([
    ["guest-own", { startedBy: "gus@example.com", areas: ["finance/"] }],
    ["finance", { startedBy: "fay@example.com", areas: ["finance/"] }],
    ["everywhere", { startedBy: "owner@example.com" }],
]);
const EVENTS: ActivityEvent[] = [
    ...[...CONVERSATIONS.keys()].map((conversationId, index) => ({ id: conversationId, at: index, direction: "in" as const, type: "message.received", conversationId })),
    { id: "gone", at: 10, direction: "in", type: "message.received", conversationId: "pruned" },
    { id: "bot", at: 11, direction: "system", type: "gateway.login_failed", provider: "discord" },
];
const ALL = EVENTS.map((event) => event.id);

test.each<[string, Reach, readonly string[]]>([
    ["the owner's own tools read every entry", OWNER_REACH, ALL],
    ["the owner reads every entry", { email: "o@example.com", tier: "owner" }, ALL],
    ["a maintainer reads every entry", { email: "m@example.com", tier: "maintainer" }, ALL],
    ["an unfenced viewer reads the conversations, never entries tied to none", { email: "v@example.com", tier: "viewer" }, ["guest-own", "finance", "everywhere"]],
    ["a member fenced to an area reads only its conversations", { email: "c@example.com", tier: "collaborator", areas: ["finance/"] }, ["guest-own", "finance"]],
    ["a guest reads only its own", { email: "gus@example.com", tier: "guest", areas: ["finance/"] }, ["guest-own"]],
])("%s", (_who, caller, read) => {
    const shows = activityScope(caller, (id) => CONVERSATIONS.get(id));
    expect(EVENTS.filter((event) => shows?.(event) ?? true).map((event) => event.id)).toEqual([...read]);
});
