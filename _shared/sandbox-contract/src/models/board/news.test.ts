import { NO_ATTENTION } from "../agent-lanes.js";
import { type NewsAgent, tellsIn } from "./news.js";

const agent = (id: string, over: Partial<NewsAgent> = {}): NewsAgent => ({ id, status: "idle", attention: NO_ATTENTION, updatedAt: 1_000, startedBy: "ada@example.com", ...over });
const tells = (...fleet: NewsAgent[]) => Object.fromEntries(tellsIn(fleet));

test("an ending is told where somebody waits for it, and an ask by the card it is drawn on", () => {
    const origin = { automationId: "nightly", provider: "schedule" };
    expect(
        tells(
            agent("done"),
            agent("works", { status: "running" }),
            agent("resumes", { status: "resuming" }),
            agent("waved", { status: "dismissing" }),
            agent("lands", { status: "landing" }),
            agent("stopped", { status: "stopped" }),
            agent("failed", { status: "error" }),
            agent("nightly", { origin, startedBy: undefined }),
            agent("parent", { status: "running" }),
            agent("reports", { startedBy: "agent:parent" }),
            agent("asks", { startedBy: "agent:parent", status: "awaiting", attention: { ...NO_ATTENTION, permission: true } }),
        ),
    ).toEqual({
        done: { kind: "finished", card: "done" },
        // Landed it is the ending, refused it is an ask.
        lands: { kind: "finished", undecided: true, card: "lands" },
        failed: { kind: "asks", card: "failed" },
        asks: { kind: "asks", card: "parent" },
    });
});

// A turn a person sends in somebody else's chat is theirs to wait for: a parent is not told of it, and an automation has
// nobody. Until 2026-12-26 such a turn ended in silence on every surface.
test("a turn a person sent is theirs, whoever the conversation works for", () => {
    const extension = { id: "intentic.pipelines", job: "pipeline-repair" };
    const parent = agent("parent", { status: "running" });
    const sub = (typed: NewsAgent["typed"]) => tells(parent, agent("sub", { startedBy: "agent:parent", typed }))["sub"]?.kind;
    const run = (typed: NewsAgent["typed"]) => tells(agent("run", { extension, typed }))["run"]?.kind;
    expect([sub(undefined), sub("steered"), sub("sent")]).toEqual([undefined, undefined, "finished"]);
    expect([run(undefined), run("steered"), run("sent")]).toEqual([undefined, "finished", "finished"]);
});
