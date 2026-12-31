import { ATTACHMENTS_DIR } from "../state/workspace-state.js";
import type { MemberTier } from "../schemas/shared.js";
import { guestReach, memberRefusal, type MemberRefusalReason, routeFloor, scopeRefusal } from "./member-reach.js";

// A request as "METHOD /path", its upload target after a space.
const asked = (request: string): [string, string, string | undefined] => {
    const [method = "", path = "", target] = request.split(" ");
    return [method, path, target];
};

type Caller = Parameters<typeof memberRefusal>[0];
const refusal = (caller: Caller, request: string) => memberRefusal(caller, ...asked(request));
const admits = (caller: Caller, request: string): boolean => refusal(caller, request) === undefined;

const SHOT = `POST /workspace/upload ${ATTACHMENTS_DIR}/u1/shot.png`;

const FLOORS: Readonly<Partial<Record<MemberTier, readonly string[]>>> = {
    viewer: [
        "GET /agents",
        "GET /agents/abc/transcript",
        "GET /workspace/file",
        "GET /events",
        // Watching, being present and one's own identity, despite being POSTs.
        "POST /agent/attach",
        "POST /system/session",
        "POST /system/presence",
        "POST /workspace/media-ticket",
        "DELETE /members/self",
        "POST /system/passkeys/register",
        "DELETE /system/passkeys/abc_123",
        // Unclassified reads.
        "GET /no/such/route",
    ],
    collaborator: [
        "POST /agent",
        "POST /agent/steer",
        "POST /agent/resume",
        "POST /agents/abc/rename",
        "POST /agents/abc/request-land",
        "POST /agents/abc/assign",
        "POST /agents/abc/break-policy",
        "POST /system/ws-ticket",
        "POST /system/sync/pair",
        // An attachment is part of the message it travels with.
        SHOT,
    ],
    writer: [
        "POST /workspace/dir",
        "DELETE /workspace/entry",
        "POST /workspace/move",
        "POST /workspace/copy",
        "POST /workspace/extract",
        // Bytes anywhere else, nowhere said, or a path that climbs back out of the attachments.
        "POST /workspace/upload app/main.ts",
        "POST /workspace/upload",
        `POST /workspace/upload ${ATTACHMENTS_DIR}/u1/../../../../config/hooks/lint.mjs`,
    ],
    maintainer: [
        // What leaves the sandbox.
        "POST /agents/abc/land",
        "POST /agents/abc/discard",
        "POST /agents/abc/auto-land",
        "POST /approvals",
        "DELETE /approvals/d1",
        // Operating the tree is not editing it.
        "POST /workspace/setup/install",
        "POST /workspace/repos/new",
        "POST /workspace/sync",
        // Reads that outrank the GET default.
        "GET /logs",
        "GET /system/usage",
        "GET /capabilities",
        "GET /secrets",
        "GET /secrets/inventory",
        "POST /secrets",
        "POST /members",
        "POST /system/sessions/revoke",
        // Unclassified changes.
        "POST /no/such/route",
    ],
    owner: ["POST /system/passkeys/policy", "POST /system/passkeys/recovery", "POST /platform/relink"],
};

describe.each(Object.entries(FLOORS))("the floor of a %s's routes", (tier, requests) => {
    test.each([...requests])("%s", (request) => {
        expect(routeFloor(...asked(request))).toBe(tier as MemberTier);
    });
});

const collaborator = { tier: "collaborator", agents: "run" } as const;
const maintainer = { tier: "maintainer" } as const;
const given = (right: NonNullable<Caller["manages"]>[number]): Caller => ({ ...collaborator, manages: [right] });

// A person given one part of the sandbox runs that part, and nothing beside it.
test.each<[string, Caller, readonly string[], readonly string[]]>([
    [
        "People & access",
        given("people"),
        ["GET /members", "POST /members", "DELETE /members", "GET /members/requests", "DELETE /members/requests", "POST /access/profiles", "POST /previews/guard"],
        ["PUT /secrets/gates/GITHUB_TOKEN", "POST /privacy/shield"],
    ],
    [
        "Secrets, short of the owner's own keyrings",
        given("secrets"),
        ["GET /secrets/inventory", "PUT /secrets/gates/GITHUB_TOKEN", "PUT /secrets/hosts/GITHUB_TOKEN", "PUT /secrets/policy/gh"],
        ["POST /secrets/type-into", "POST /secrets/keyrings/pair", "POST /members"],
    ],
    ["the privacy shield", given("privacy"), ["POST /privacy/shield", "POST /privacy/reveal", "POST /privacy/known/forget"], ["POST /members"]],
    ["AI accounts of one's own", given("ownAccounts"), ["POST /accounts/claude/login/start", "POST /accounts/claude/disconnect"], ["POST /members"]],
    [
        "everything, short of the owner's own door",
        maintainer,
        ["GET /members", "POST /privacy/reveal", "POST /settings/agent-domain"],
        ["POST /system/passkeys/policy", "POST /platform/relink"],
    ],
])("a person given %s", (_name, person, opens, shut) => {
    expect(opens.filter((request) => !admits(person, request))).toEqual([]);
    expect(shut.filter((request) => admits(person, request))).toEqual([]);
    // What was opened is what they were given: without it, none of these is a collaborator's.
    expect(opens.filter((request) => admits(collaborator, request))).toEqual([]);
});

// Every guest is kept to folders, and each workspace read below applies that fence itself, so none can answer with the whole tree.
const GUEST_OPEN = [
    "POST /agent",
    "POST /agent/attach",
    "POST /agent/reply",
    "GET /agents",
    "GET /agents/abc/transcript",
    "GET /personas",
    "GET /providers",
    "GET /events",
    "POST /system/session",
    "POST /speech/transcribe",
    "DELETE /members/self",
    "DELETE /system/passkeys/abc_123",
    "GET /phone-rules",
    "POST /phone-rules/pixel/time",
    "GET /push/config",
    "POST /push/subscribe",
    "GET /workspace/tree",
    "GET /workspace/file",
    "GET /workspace/search",
    "GET /workspace/raw",
    SHOT,
];
const GUEST_SHUT = [
    "PUT /phone-rules/pixel",
    "POST /workspace/upload support/note.md",
    "POST /workspace/upload",
    "DELETE /workspace/file",
    "POST /workspace/move",
    "GET /sessions",
    "GET /agents/search",
    "POST /agent/route-chat",
    "POST /personas",
    "GET /secrets",
    "POST /agents/abc/land",
    "POST /agents/abc/request-land",
    "POST /system/ws-ticket",
    // Its list is the whole of its admission: a viewer reads this one.
    "GET /no/such/route",
];

test("a guest reaches the chat it drives and the reads a composer needs, and nothing its list does not name", () => {
    const guest = { tier: "guest", areas: ["support/"] } as const;
    expect(GUEST_OPEN.filter((request) => !guestReach(...asked(request)) || !admits(guest, request))).toEqual([]);
    expect(GUEST_SHUT.filter((request) => guestReach(...asked(request)) || refusal(guest, request)?.reason !== "guest")).toEqual([]);
});

test.each<[Caller, string, ReturnType<typeof memberRefusal>]>([
    [{ tier: "viewer" }, "POST /agent", { error: "collaborator access required", floor: "collaborator", reason: "floor" }],
    [collaborator, "POST /agent", undefined],
    [collaborator, "POST /workspace/move", { error: "writer access required", floor: "writer", reason: "floor" }],
    [{ tier: "writer" }, "POST /workspace/move", undefined],
    [{ tier: "writer" }, "POST /agents/abc/land", { error: "maintainer access required", floor: "maintainer", reason: "floor" }],
    // Editing by hand and running agents are separate answers: the writer tier clears the agents' floor by rank only.
    [{ tier: "writer", agents: "off" }, "POST /agent", { error: "running agents is not on for you here", floor: "collaborator", reason: "agents-off" }],
    [{ tier: "writer", agents: "off" }, "POST /workspace/dir", undefined],
    [{ tier: "writer", agents: "run" }, "POST /agent", undefined],
])("%j asking %s", (caller, request, answer) => {
    expect(refusal(caller, request)).toEqual(answer);
});

// A home-only member is a guest whose one conversation is its home (conversations/home/home-conversation.ts): the guest
// list, and the land press when its home lands by itself, which the route then admits on that home alone.
test("a home-only member presses land only when its work lands by itself, and ships nothing else", () => {
    const homeOnly = { tier: "guest", agents: "home" } as const;
    const lands = { ...homeOnly, lands: true } as const;
    expect([homeOnly, lands, { ...lands, agents: "chat" as const }].map((caller) => admits(caller, "POST /agents/abc/land"))).toEqual([false, true, false]);
    for (const request of ["POST /agents/abc/discard", "POST /agents/abc/settle", "POST /agents/abc/auto-land", "POST /git/root/commit"]) {
        expect(refusal(lands, request)).toMatchObject({ reason: "guest" });
    }
});

// A home-only person whose assistant wears a role they were given talks with it; undoing, muting or putting it away is
// for whoever gave it (schemas/members.ts assistantRoleOf).
test("a person whose assistant was set up for them talks with it, and does not undo, mute or put it away", () => {
    const guided = { tier: "guest", agents: "home", assistants: ["guide"] } as const;
    for (const request of ["POST /agents/home/clear", "POST /agents/abc/clear", "POST /agent/rewind", "POST /agents/archive", "POST /agents/abc/notify"]) {
        expect(refusal(guided, request)).toMatchObject({ reason: "guided", floor: "maintainer" });
    }
    for (const request of ["POST /agent", "POST /agent/stop", "POST /agent/reply", "POST /agent/steer", "POST /seal/abc", "GET /agents/home", "POST /agents/abc/fresh", "POST /agents/abc/topic"]) {
        expect(refusal(guided, request)).toBeUndefined();
    }
    // An assistant of one's own, and a person who only chats, are not held to it.
    expect(admits({ tier: "guest", agents: "home" }, "POST /agents/home/clear")).toBe(true);
    expect(admits({ ...guided, agents: "chat" }, "POST /agent/rewind")).toBe(true);
});

// What a person another sandbox routes may do here. POST /agent is on the guest list, so only the scope keeps a guest and
// a home-only member off a conversation another sandbox opens for them.
test.each<[string, Caller, Record<"report" | "read" | "drop" | "wake" | "task", MemberRefusalReason | undefined>]>([
    ["a guest", { tier: "guest", agents: "chat" }, { report: undefined, read: undefined, drop: "guest", wake: "guest", task: "guest" }],
    ["a viewer", { tier: "viewer" }, { report: undefined, read: undefined, drop: "floor", wake: "floor", task: "floor" }],
    ["a collaborator", collaborator, { report: undefined, read: undefined, drop: undefined, wake: undefined, task: undefined }],
    // A drop runs no agent, unless it wakes a conversation.
    ["a writer without agents", { tier: "writer", agents: "off" }, { report: undefined, read: undefined, drop: undefined, wake: "agents-off", task: "agents-off" }],
    ["a home-only collaborator", { tier: "collaborator", agents: "home" }, { report: undefined, read: undefined, drop: undefined, wake: "agents-off", task: "agents-off" }],
    ["the owner", { tier: "owner" }, { report: undefined, read: undefined, drop: undefined, wake: undefined, task: undefined }],
])("%s routed from another sandbox is refused as %j says", (_name, caller, refused) => {
    expect({
        report: scopeRefusal(caller, "report")?.reason,
        read: scopeRefusal(caller, "read")?.reason,
        drop: scopeRefusal(caller, "drop")?.reason,
        wake: scopeRefusal(caller, "drop", { wake: true })?.reason,
        task: scopeRefusal(caller, "task")?.reason,
    }).toEqual(refused);
});
