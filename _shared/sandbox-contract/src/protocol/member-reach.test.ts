import { ATTACHMENTS_DIR } from "../state/workspace-state.js";
import { guestReach, memberRefusal, routeFloor, scopeRefusal } from "./member-reach.js";

describe("routeFloor", () => {
    test("reads floor at viewer: fleet, transcripts, workspace files, git log", () => {
        expect(routeFloor("GET", "/agents")).toBe("viewer");
        expect(routeFloor("GET", "/agents/abc/transcript")).toBe("viewer");
        expect(routeFloor("GET", "/workspace/file")).toBe("viewer");
        expect(routeFloor("GET", "/events")).toBe("viewer");
    });

    test("watching and being present are viewer despite being POSTs", () => {
        expect(routeFloor("POST", "/agent/attach")).toBe("viewer");
        expect(routeFloor("POST", "/system/session")).toBe("viewer");
        expect(routeFloor("POST", "/system/presence")).toBe("viewer");
        expect(routeFloor("POST", "/workspace/media-ticket")).toBe("viewer");
        expect(routeFloor("DELETE", "/members/self")).toBe("viewer");
        // One's own passkeys are identity, like staying signed in; the handler holds another member's to whoever runs people.
        expect(routeFloor("GET", "/system/passkeys")).toBe("viewer");
        expect(routeFloor("POST", "/system/passkeys/register/options")).toBe("viewer");
        expect(routeFloor("POST", "/system/passkeys/register")).toBe("viewer");
        expect(routeFloor("DELETE", "/system/passkeys/abc_123")).toBe("viewer");
    });

    test("driving agents is the collaborator tier", () => {
        expect(routeFloor("POST", "/agent")).toBe("collaborator");
        expect(routeFloor("POST", "/agent/steer")).toBe("collaborator");
        expect(routeFloor("POST", "/agents/abc/rename")).toBe("collaborator");
        expect(routeFloor("POST", "/agents/abc/request-land")).toBe("collaborator");
        expect(routeFloor("POST", "/agents/abc/assign")).toBe("collaborator");
        // Resuming is the same turn again, so it belongs to whoever may start one; arming auto-land does not.
        expect(routeFloor("POST", "/agent/resume")).toBe("collaborator");
        expect(routeFloor("POST", "/agents/abc/break-policy")).toBe("collaborator");
        expect(routeFloor("POST", "/agents/abc/auto-land")).toBe("maintainer");
        // An attachment is part of the message it travels with, so the upload route answers at this tier for
        // the address attachments land at — and only for that one (the workspace write below).
        expect(routeFloor("POST", "/workspace/upload", `${ATTACHMENTS_DIR}/u1/shot.png`)).toBe("collaborator");
        expect(routeFloor("POST", "/system/ws-ticket")).toBe("collaborator");
        expect(routeFloor("POST", "/system/sync/pair")).toBe("collaborator");
    });

    test("changing files in the shared tree is the writer tier", () => {
        expect(routeFloor("POST", "/workspace/dir")).toBe("writer");
        expect(routeFloor("DELETE", "/workspace/entry")).toBe("writer");
        expect(routeFloor("POST", "/workspace/move")).toBe("writer");
        expect(routeFloor("POST", "/workspace/copy")).toBe("writer");
        expect(routeFloor("POST", "/workspace/extract")).toBe("writer");
        // Writing bytes into the shared tree is that same edit, whichever door it uses: the upload route only
        // drops to collaborator for an attachment address, so a plain file, a missing target, and a path that
        // climbs back out of the attachments dir all land here with move and delete. Where in the tree any of
        // them may land is the fence's answer, not this one (areas/area-fence.integration.test.ts).
        expect(routeFloor("POST", "/workspace/upload", "app/main.ts")).toBe("writer");
        expect(routeFloor("POST", "/workspace/upload")).toBe("writer");
        expect(routeFloor("POST", "/workspace/upload", `${ATTACHMENTS_DIR}/u1/../../../../config/hooks/lint.mjs`)).toBe("writer");
    });

    test("what leaves the sandbox floors at maintainer: land, discard, approvals", () => {
        expect(routeFloor("POST", "/agents/abc/land")).toBe("maintainer");
        expect(routeFloor("POST", "/agents/abc/discard")).toBe("maintainer");
        expect(routeFloor("POST", "/approvals")).toBe("maintainer");
        expect(routeFloor("DELETE", "/approvals/d1")).toBe("maintainer");
    });

    test("operating the tree is not editing it, and stays at maintainer", () => {
        expect(routeFloor("POST", "/workspace/setup")).toBe("maintainer");
        expect(routeFloor("POST", "/workspace/setup/install")).toBe("maintainer");
        expect(routeFloor("POST", "/workspace/repos")).toBe("maintainer");
        expect(routeFloor("POST", "/workspace/repos/new")).toBe("maintainer");
        expect(routeFloor("POST", "/workspace/sync")).toBe("maintainer");
    });

    test("operator reads outrank the GET default: logs, usage, capabilities", () => {
        expect(routeFloor("GET", "/logs")).toBe("maintainer");
        expect(routeFloor("GET", "/system/usage")).toBe("maintainer");
        expect(routeFloor("GET", "/capabilities")).toBe("maintainer");
    });

    test("the secrets surface belongs to the operating tier, reads included", () => {
        expect(routeFloor("GET", "/secrets")).toBe("maintainer");
        expect(routeFloor("POST", "/secrets")).toBe("maintainer");
        expect(routeFloor("GET", "/secrets/inventory")).toBe("maintainer");
    });

    test("an unclassified route falls to the fail-safe defaults: viewer for reads, maintainer for mutations", () => {
        expect(routeFloor("GET", "/no/such/route")).toBe("viewer");
        expect(routeFloor("POST", "/no/such/route")).toBe("maintainer");
        expect(routeFloor("POST", "/members")).toBe("maintainer");
        expect(routeFloor("POST", "/system/sessions/revoke")).toBe("maintainer");
        // The require-passkey switch and its recovery codes are the owner's own door, and are floored there.
        expect(routeFloor("POST", "/system/passkeys/policy")).toBe("owner");
        expect(routeFloor("POST", "/system/passkeys/recovery")).toBe("owner");
        expect(routeFloor("POST", "/platform/relink")).toBe("owner");
    });
});

describe("memberRefusal for a person given part of the sandbox", () => {
    const collaborator = { tier: "collaborator" as const, agents: "run" as const };

    test("People & access opens the roster, its requests, areas, profiles and the preview guard, and nothing else", () => {
        const people = { ...collaborator, manages: ["people" as const] };
        for (const [method, path] of [
            ["GET", "/members"],
            ["POST", "/members"],
            ["DELETE", "/members"],
            ["GET", "/members/requests"],
            ["DELETE", "/members/requests"],
            ["POST", "/areas"],
            ["DELETE", "/areas/docs"],
            ["GET", "/access/profiles"],
            ["POST", "/access/profiles"],
            ["POST", "/previews/guard"],
        ] as const) {
            expect(memberRefusal(people, method, path)).toBeUndefined();
            expect(memberRefusal(collaborator, method, path)).toMatchObject({ floor: "maintainer", reason: "floor" });
        }
        expect(memberRefusal(people, "PUT", "/secrets/gates/GITHUB_TOKEN")).toMatchObject({ floor: "maintainer" });
        expect(memberRefusal(people, "POST", "/privacy/shield")).toMatchObject({ floor: "maintainer" });
    });

    test("Secrets opens the Secrets page whole but never the owner's own keyrings", () => {
        const secrets = { ...collaborator, manages: ["secrets" as const] };
        expect(memberRefusal(secrets, "GET", "/secrets/inventory")).toBeUndefined();
        expect(memberRefusal(secrets, "PUT", "/secrets/gates/GITHUB_TOKEN")).toBeUndefined();
        expect(memberRefusal(secrets, "PUT", "/secrets/hosts/GITHUB_TOKEN")).toBeUndefined();
        expect(memberRefusal(secrets, "PUT", "/secrets/policy/gh")).toBeUndefined();
        expect(memberRefusal(secrets, "POST", "/secrets/type-into")).toMatchObject({ floor: "maintainer" });
        expect(memberRefusal(secrets, "POST", "/secrets/keyrings/pair")).toMatchObject({ floor: "maintainer" });
    });

    test("the privacy shield and AI accounts of one's own each open their own routes", () => {
        const privacy = { ...collaborator, manages: ["privacy" as const] };
        expect(memberRefusal(privacy, "POST", "/privacy/shield")).toBeUndefined();
        expect(memberRefusal(privacy, "POST", "/privacy/reveal")).toBeUndefined();
        expect(memberRefusal(privacy, "POST", "/privacy/known/forget")).toBeUndefined();
        const own = { ...collaborator, manages: ["ownAccounts" as const] };
        expect(memberRefusal(own, "POST", "/accounts/claude/login/start")).toBeUndefined();
        expect(memberRefusal(own, "POST", "/accounts/claude/disconnect")).toBeUndefined();
        expect(memberRefusal(collaborator, "POST", "/accounts/claude/login/start")).toMatchObject({ floor: "maintainer" });
    });

    test("Full access reaches what the owner ran alone before, short of the owner's own door", () => {
        const maintainer = { tier: "maintainer" as const };
        expect(memberRefusal(maintainer, "GET", "/members")).toBeUndefined();
        expect(memberRefusal(maintainer, "POST", "/privacy/reveal")).toBeUndefined();
        expect(memberRefusal(maintainer, "POST", "/settings/agent-domain")).toBeUndefined();
        expect(memberRefusal(maintainer, "POST", "/system/passkeys/policy")).toMatchObject({ floor: "owner" });
        expect(memberRefusal(maintainer, "POST", "/platform/relink")).toMatchObject({ floor: "owner" });
    });
});

describe("guestReach", () => {
    test("the chat a guest drives, the cards it holds, and the reads a composer needs", () => {
        expect(guestReach("POST", "/agent")).toBe(true);
        expect(guestReach("POST", "/agent/attach")).toBe(true);
        expect(guestReach("POST", "/agent/reply")).toBe(true);
        expect(guestReach("GET", "/agents")).toBe(true);
        expect(guestReach("GET", "/agents/abc/transcript")).toBe(true);
        expect(guestReach("GET", "/personas")).toBe(true);
        expect(guestReach("GET", "/providers")).toBe(true);
        expect(guestReach("GET", "/events")).toBe(true);
        expect(guestReach("POST", "/system/session")).toBe(true);
        expect(guestReach("POST", "/speech/transcribe")).toBe(true);
        expect(guestReach("DELETE", "/members/self")).toBe(true);
        expect(guestReach("DELETE", "/system/passkeys/abc_123")).toBe(true);
        expect(guestReach("POST", "/workspace/upload", `${ATTACHMENTS_DIR}/u1/shot.png`)).toBe(true);
    });

    test("a guest's own phone rules and their own devices' notifications", () => {
        expect(guestReach("GET", "/phone-rules")).toBe(true);
        expect(guestReach("POST", "/phone-rules/pixel/time")).toBe(true);
        expect(guestReach("PUT", "/phone-rules/pixel")).toBe(false);
        expect(guestReach("GET", "/push/config")).toBe(true);
        expect(guestReach("POST", "/push/subscribe")).toBe(true);
        expect(guestReach("POST", "/push/unsubscribe")).toBe(true);
        expect(guestReach("GET", "/push/notification")).toBe(true);
    });

    // Every guest holds an area — the roster refuses one that names none (auth.ts MemberSchema) — and each route below
    // applies that fence itself, so none of them can answer with the whole tree.
    test("a guest reads the workspace, which its own fence then cuts", () => {
        expect(guestReach("GET", "/workspace/tree")).toBe(true);
        expect(guestReach("GET", "/workspace/file")).toBe(true);
        expect(guestReach("GET", "/workspace/search")).toBe(true);
        expect(guestReach("GET", "/workspace/raw")).toBe(true);
        expect(guestReach("GET", "/areas")).toBe(true);
        // Reads only: the tier writes nothing but the attachment that rides with its own message.
        expect(guestReach("POST", "/workspace/upload", "support/note.md")).toBe(false);
        expect(guestReach("DELETE", "/workspace/file")).toBe(false);
        expect(guestReach("POST", "/areas")).toBe(false);
    });

    test("the past, the box, and every ship control stay shut, and so does anything unnamed", () => {
        expect(guestReach("POST", "/workspace/upload", "app/main.ts")).toBe(false);
        expect(guestReach("POST", "/workspace/upload")).toBe(false);
        expect(guestReach("GET", "/sessions")).toBe(false);
        expect(guestReach("GET", "/agents/search")).toBe(false);
        expect(guestReach("POST", "/agent/route-chat")).toBe(false);
        expect(guestReach("POST", "/personas")).toBe(false);
        expect(guestReach("GET", "/secrets")).toBe(false);
        expect(guestReach("POST", "/agents/abc/land")).toBe(false);
        expect(guestReach("POST", "/agents/abc/request-land")).toBe(false);
        expect(guestReach("POST", "/system/ws-ticket")).toBe(false);
        expect(guestReach("GET", "/no/such/route")).toBe(false);
    });
});

describe("memberRefusal", () => {
    test("a tier below the floor is refused with the floor named; a guest off its list with its own sentence", () => {
        expect(memberRefusal({ tier: "viewer" }, "POST", "/agent")).toEqual({ error: "collaborator access required", floor: "collaborator", reason: "floor" });
        expect(memberRefusal({ tier: "collaborator" }, "POST", "/agent")).toBeUndefined();
        expect(memberRefusal({ tier: "guest", areas: ["support"] }, "POST", "/agent")).toBeUndefined();
        expect(memberRefusal({ tier: "guest", areas: ["support"] }, "POST", "/workspace/move")).toEqual({
            error: "not open to a guest member",
            floor: "viewer",
            reason: "guest",
        });
        // A guest never clears a floor by rank: the list is the whole of its admission.
        expect(memberRefusal({ tier: "guest", areas: ["support"] }, "GET", "/no/such/route")).toEqual({
            error: "not open to a guest member",
            floor: "viewer",
            reason: "guest",
        });
        expect(memberRefusal({ tier: "viewer" }, "GET", "/no/such/route")).toBeUndefined();
    });

    test("a writer clears the file routes and nothing that ships or operates", () => {
        expect(memberRefusal({ tier: "writer", areas: ["support"] }, "POST", "/workspace/move")).toBeUndefined();
        expect(memberRefusal({ tier: "writer", areas: ["support"] }, "POST", "/workspace/upload", "support/note.md")).toBeUndefined();
        expect(memberRefusal({ tier: "collaborator" }, "POST", "/workspace/move")).toEqual({ error: "writer access required", floor: "writer", reason: "floor" });
        expect(memberRefusal({ tier: "writer", areas: ["support"] }, "POST", "/agents/abc/land")).toEqual({
            error: "maintainer access required",
            floor: "maintainer",
            reason: "floor",
        });
        expect(memberRefusal({ tier: "writer", areas: ["support"] }, "GET", "/secrets")).toEqual({
            error: "maintainer access required",
            floor: "maintainer",
            reason: "floor",
        });
    });
});

// Editing by hand and running agents are separate answers: a person who edits without agents holds the writer tier,
// which clears the collaborator floor by rank, and is kept off it by their own answer.
describe("memberRefusal for a person with agents off", () => {
    test("refuses every agent door and keeps the file doors open", () => {
        const editor = { tier: "writer" as const, agents: "off" as const };
        expect(memberRefusal(editor, "POST", "/agent")).toEqual({ error: "running agents is not on for you here", floor: "collaborator", reason: "agents-off" });
        expect(memberRefusal(editor, "POST", "/agents/abc/request-land")).toMatchObject({ floor: "collaborator" });
        expect(memberRefusal(editor, "POST", "/workspace/dir")).toBeUndefined();
        expect(memberRefusal(editor, "GET", "/workspace/tree")).toBeUndefined();
        expect(memberRefusal({ tier: "writer", agents: "run" }, "POST", "/agent")).toBeUndefined();
    });
});

// A home-only member is a guest whose one conversation is its home (conversations/home/home-conversation.ts): the guest
// list, and the land press when its home lands by itself, which the route then admits on that home alone.
describe("a home-only member", () => {
    const homeOnly = { tier: "guest", agents: "home" } as const;

    test("reaches what a guest reaches, and the land press only when its work lands by itself", () => {
        expect(memberRefusal(homeOnly, "POST", "/agent")).toBeUndefined();
        expect(memberRefusal(homeOnly, "GET", "/agents/home")).toBeUndefined();
        expect(memberRefusal(homeOnly, "POST", "/agents/abc/land")).toEqual({ error: "not open to a guest member", floor: "viewer", reason: "guest" });
        expect(memberRefusal({ ...homeOnly, lands: true }, "POST", "/agents/abc/land")).toBeUndefined();
    });

    test("never discards, settles, sets a conversation's landing, or commits, whatever it may land", () => {
        const lands = { ...homeOnly, lands: true } as const;
        for (const [method, path] of [
            ["POST", "/agents/abc/discard"],
            ["POST", "/agents/abc/settle"],
            ["POST", "/agents/abc/auto-land"],
            ["POST", "/git/root/commit"],
        ] as const) {
            expect(memberRefusal(lands, method, path)).toEqual({ error: "not open to a guest member", floor: "viewer", reason: "guest" });
        }
    });

    test("a chatting guest granted nothing of the kind does not reach the land press", () => {
        expect(memberRefusal({ tier: "guest", agents: "chat", lands: true }, "POST", "/agents/abc/land")).toEqual({
            error: "not open to a guest member",
            floor: "viewer",
            reason: "guest",
        });
    });
});

describe("scopeRefusal", () => {
    const guest = { tier: "guest", agents: "chat" } as const;
    const viewer = { tier: "viewer" } as const;
    const collaborator = { tier: "collaborator", agents: "run" } as const;
    const handsOnly = { tier: "writer", agents: "off" } as const;
    const homeOnly = { tier: "collaborator", agents: "home" } as const;

    test("a report and a read admit anyone on the roster, a guest included", () => {
        for (const caller of [guest, viewer, collaborator, handsOnly, homeOnly]) {
            expect(scopeRefusal(caller, "report")).toBeUndefined();
            expect(scopeRefusal(caller, "read")).toBeUndefined();
        }
    });

    test("a drop is the collaborator's and up, never a guest's, and a writer whose agents are off may drop", () => {
        expect(scopeRefusal(guest, "drop")).toMatchObject({ floor: "collaborator", reason: "guest" });
        expect(scopeRefusal(viewer, "drop")).toMatchObject({ floor: "collaborator", reason: "floor" });
        expect(scopeRefusal(collaborator, "drop")).toBeUndefined();
        expect(scopeRefusal(handsOnly, "drop")).toBeUndefined();
    });

    test("a drop that wakes a conversation also needs running agents", () => {
        expect(scopeRefusal(collaborator, "drop", { wake: true })).toBeUndefined();
        expect(scopeRefusal(handsOnly, "drop", { wake: true })).toMatchObject({ reason: "agents-off" });
        expect(scopeRefusal(homeOnly, "drop", { wake: true })).toMatchObject({ reason: "agents-off" });
    });

    test("a task needs running agents here, and neither a guest nor a home-only member gets one", () => {
        // POST /agent is on the guest list, so memberRefusal alone would admit a guest: the scope names them apart.
        expect(memberRefusal(guest, "POST", "/agent")).toBeUndefined();
        expect(scopeRefusal(guest, "task")).toMatchObject({ reason: "guest" });
        expect(scopeRefusal(homeOnly, "task")).toMatchObject({ reason: "agents-off" });
        expect(scopeRefusal(viewer, "task")).toMatchObject({ reason: "floor" });
        expect(scopeRefusal(handsOnly, "task")).toMatchObject({ reason: "agents-off" });
        expect(scopeRefusal(collaborator, "task")).toBeUndefined();
        expect(scopeRefusal({ tier: "owner" }, "task")).toBeUndefined();
    });
});

// A home-only person whose assistant wears a role they were given talks with it; undoing, muting or putting it away is
// for whoever gave it (schemas/members.ts assistantRoleOf).
describe("a person whose assistant was set up for them", () => {
    const guided = { tier: "guest", agents: "home", assistants: ["guide"] } as const;

    test("is refused what undoes, mutes or puts away the conversation, and keeps talking in it", () => {
        for (const path of ["/agents/home/clear", "/agent/rewind", "/agents/archive", "/agents/abc/notify"]) {
            expect(memberRefusal(guided, "POST", path)).toMatchObject({ reason: "guided", floor: "maintainer" });
        }
        for (const path of ["/agent", "/agent/stop", "/agent/reply", "/agent/steer", "/seal/abc"]) {
            expect(memberRefusal(guided, "POST", path)).toBeUndefined();
        }
        expect(memberRefusal(guided, "GET", "/agents/home")).toBeUndefined();
    });

    test("nobody else is held to it: an assistant of one's own, and a person who only chats", () => {
        expect(memberRefusal({ tier: "guest", agents: "home" }, "POST", "/agents/home/clear")).toBeUndefined();
        expect(memberRefusal({ tier: "guest", agents: "chat", assistants: ["guide"] }, "POST", "/agent/rewind")).toBeUndefined();
    });
});
