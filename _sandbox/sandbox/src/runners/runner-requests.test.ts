import { forgetRemoteRequest, forgetRemoteRequestsOf, noteRemoteRequest, remoteRequestOf, resetRemoteRequests } from "./runner-requests.js";

/* The table that lets a parent answer a card it did not raise. */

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
