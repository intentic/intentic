import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { unstubbed } from "@intentic/testing";
import type { Caller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { everyPush } from "./every-push.js";

// Which copies' pushes the `pushes` route answers, and to whom: the shared tree's and a branch's to anyone reading git, a
// conversation's copy only to whoever is shown that conversation, and none from a copy whose conversation is gone.

const run = (repo: string, sentBy: NonNullable<PushRun["sentBy"]>): PushRun => ({ status: "failed", repo, command: "git push", output: "", sentBy });

const started = { mine: "guest@example.com", theirs: "owner@example.com" } as const;
const agents = unstubbed<Services["agents"]>("agents", {
    entry: (id: string) => (id === "mine" || id === "theirs" ? conversationEntry({ id, identity: { startedBy: started[id] } }) : undefined),
});

const copies = [
    { view: undefined, pushRuns: { held: () => [run("root", "backup"), run("web", "push")] } },
    { view: { branch: "feature/x", repo: "web" }, pushRuns: { held: () => [run("web", "push")] } },
    { view: { agent: "mine" }, pushRuns: { held: () => [run("api", "push")] } },
    { view: { agent: "theirs" }, pushRuns: { held: () => [run("api", "push")] } },
    { view: { agent: "gone" }, pushRuns: { held: () => [run("api", "push")] } },
];

test("the owner's own tool reads every copy's last push, each with the copy it was sent from and what sent it", () => {
    const { pushes } = everyPush({ agents }, () => copies)(undefined);
    expect(pushes.map((push) => [push.view, push.run.repo, push.run.sentBy])).toEqual([
        [undefined, "root", "backup"],
        [undefined, "web", "push"],
        [{ branch: "feature/x", repo: "web" }, "web", "push"],
        [{ agent: "mine" }, "api", "push"],
        [{ agent: "theirs" }, "api", "push"],
    ]);
});

test("a guest reads the shared tree's, a branch's and their own conversation's, not another's", () => {
    const guest: Caller = { email: "guest@example.com", tier: "guest" };
    const { pushes } = everyPush({ agents }, () => copies)(guest);
    expect(pushes.map((push) => push.view?.agent ?? push.view?.branch ?? "shared")).toEqual(["shared", "shared", "feature/x", "mine"]);
});
