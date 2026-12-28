import { unstubbed } from "@intentic/testing";
import type { Caller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import type { Yes } from "../grants/grants.js";
import type { RunnerClient } from "./runner-peer.js";
import { forgetRemoteRequest, forgetRemoteRequestsOf, noteRemoteRequest, remoteRequestOf, replyOnRunner, resetRemoteRequests } from "./runner-requests.js";

/* The table that lets a parent answer a card it did not raise, and the trusted parent-to-runner reply relay. */

beforeEach(() => resetRemoteRequests());

test("an id is known until its card resolves, or the turn that raised it ends, other conversations left alone", () => {
    noteRemoteRequest("a", { runnerId: "rog", conversationId: "c1" });
    noteRemoteRequest("b", { runnerId: "rog", conversationId: "c1" });
    noteRemoteRequest("c", { runnerId: "omen", conversationId: "c2" });
    // A late answer must not be sent at a runner that closed the card.
    forgetRemoteRequest("a");
    expect(remoteRequestOf("a")).toBeUndefined();
    expect(remoteRequestOf("b")).toEqual({ runnerId: "rog", conversationId: "c1" });
    forgetRemoteRequestsOf("c1");
    expect(remoteRequestOf("b")).toBeUndefined();
    expect(remoteRequestOf("c")).toEqual({ runnerId: "omen", conversationId: "c2" });
});

/* THE BOUND, and the reason it evicts the OLDEST rather than refusing new ones: the ids arrive from a remote agent's own frames. */
test("the table is bounded, oldest-first, and re-noting an id does not renew its place", () => {
    for (let index = 0; index < 2_000; index += 1) {
        noteRemoteRequest(`req-${index}`, { runnerId: "rog", conversationId: `c${index}` });
    }
    // Re-noting the oldest keeps its original position, so it is still the next to go.
    noteRemoteRequest("req-0", { runnerId: "rog", conversationId: "moved?" });
    expect(remoteRequestOf("req-0")?.conversationId).toBe("c0");
    noteRemoteRequest("req-2000", { runnerId: "rog", conversationId: "c2000" });
    expect(remoteRequestOf("req-0")).toBeUndefined();
    expect(remoteRequestOf("req-1")).toEqual({ runnerId: "rog", conversationId: "c1" });
    expect(remoteRequestOf("req-2000")).toEqual({ runnerId: "rog", conversationId: "c2000" });
});

const caller: Caller = { email: "owner@acme.dev", tier: "owner", areas: ["src"], manages: ["secrets"] };

const relay = (answer: { readonly applied: boolean; readonly standingConversationId?: string; readonly refused?: string }) => {
    const forwarded: Parameters<RunnerClient["reply"]>[0][] = [];
    const grants: Yes[] = [];
    const client = unstubbed<RunnerClient>("runner", {
        reply: async (input) => {
            forwarded.push(input);
            return answer;
        },
    });
    const services = unstubbed<Services>("parent", {
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { client: () => client }),
        conversations: unstubbed<Services["conversations"]>("conversations", {}),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/work" }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        grants: unstubbed<Services["grants"]>("grants", {
            give: async (given) => {
                grants.push(given);
                return true;
            },
        }),
    });
    noteRemoteRequest("remote-card", { runnerId: "rog", conversationId: "c1" });
    return { forwarded, grants, services };
};

const everything = { kind: "permission", requestId: "remote-card", decision: "everything" } as const;

test("a remote reply carries the verified caller and shares its eligible standing grant with the parent", async () => {
    const { forwarded, grants, services } = relay({ applied: true, standingConversationId: "c1" });
    expect(await replyOnRunner(services, everything, caller)).toBe("settled");
    expect(forwarded[0]).toMatchObject({ kind: "permission", decision: "everything", caller: { email: caller.email, tier: caller.tier } });
    expect(grants).toEqual([{ kind: "everything", conversationId: "c1", what: "", by: caller.email }]);
    expect(remoteRequestOf("remote-card")).toBeUndefined();
});

test("a runner cannot point the parent's standing grant at another conversation", async () => {
    const { grants, services } = relay({ applied: true, standingConversationId: "c2" });
    expect(await replyOnRunner(services, everything, caller)).toBe("settled");
    expect(grants).toEqual([]);
});

test("a refused remote reply neither grants nor forgets the parked card, and says why it was refused", async () => {
    const { grants, services } = relay({ applied: false, refused: "Only the owner can do this." });
    expect(await replyOnRunner(services, everything, caller)).toEqual({ refused: "Only the owner can do this." });
    expect(grants).toEqual([]);
    expect(remoteRequestOf("remote-card")).toEqual({ runnerId: "rog", conversationId: "c1" });
});
