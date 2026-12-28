import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { everyPush } from "./every-push.js";
import { OWNER_REACH } from "../auth/actor.js";

const started = { mine: "guest@example.com", theirs: "owner@example.com" } as const;
const agents = unstubbed<Services["agents"]>("agents", {
    entry: (id: string) => (id === "mine" || id === "theirs" ? conversationEntry({ id, identity: { startedBy: started[id] } }) : undefined),
});
const run: PushRun = { status: "failed", repo: "web", command: "git push", output: "" };
const copies = [undefined, { branch: "feature/x", repo: "web" }, { agent: "mine" }, { agent: "theirs" }, { agent: "gone" }].map((view) => ({ view, pushRuns: { held: () => [run] } }));

test("a conversation's pushes are read only by whoever is shown it, and a gone one's by nobody", () => {
    const read = (caller: Parameters<ReturnType<typeof everyPush>>[0]) =>
        everyPush({ agents }, () => copies)(caller).pushes.map(({ view }) => view?.agent ?? view?.branch ?? "shared");
    expect(read(OWNER_REACH)).toEqual(["shared", "feature/x", "mine", "theirs"]);
    expect(read({ email: "guest@example.com", tier: "guest" })).toEqual(["shared", "feature/x", "mine"]);
});
