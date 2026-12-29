import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { childActor } from "../../../auth/principal.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { noIsolation } from "../../../conversations/worktrees/isolation.testing.js";
import { createAgentWorktrees } from "../../../conversations/worktrees/worktrees.js";
import { testConfig } from "../../../env.config.testing.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { gitOut } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import { createLogger } from "../../../logger.js";
import { turnOf } from "../../../runners/runner-service.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { ensureComposedWorktree } from "../../context/conversation-context.js";
import { conversationIdentity, placedTurn } from "./turn-placement.js";
import { worktreePlacement } from "./worktree-placement.js";

/* A RUNNER'S OWN DAEMON, HOLDING A CHILD AND ITS PARENT, both sent there by the sandbox it works for (2026-12-29,
   sub-dew-8xpy). That sandbox lands each of them; the runner wrote the child into the parent's checkout as well, with
   the main-line commits the child had moved onto and the parent had not, and both branches then clashed with the main
   line over work neither had written. The turns come in through the runner's own door (turnOf) over real git. */

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const commit = async (dir: string, message: string): Promise<void> => {
    await gitOut(dir, "add", "-A");
    await gitOut(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
};

const onRunner = async () => {
    const root = await mkdtemp(join(tmpdir(), "dispatched-family-"));
    tempDirs.push(root);
    const work = join(root, "work");
    const historyRoot = join(root, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "app.ts"), "line one\n");
    await commit(work, "baseline");
    const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
    const agentWorktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf: createPerfTracker(logger),
    });
    const deps = services({ ...recordingTurnStores().overrides, agentWorktrees, workspace, config: { ...testConfig, historyRoot } });

    // One turn the parent sandbox sends, whose agent does `works` in its checkout; answers the frames it sees come back.
    const turn = async (
        sent: Pick<RunnerTurn, "conversationId"> & Partial<RunnerTurn>,
        works: (checkout: string) => Promise<void>,
    ): Promise<AgentEvent[]> => {
        const { conversationId: id } = sent;
        const { turn: taken } = turnOf({
            principalChain: { kind: "open" },
            branch: `agent/${id}`,
            prompt: "go",
            provider: "claude",
            harness: "native",
            ...sent,
        });
        if (taken === undefined) {
            throw new Error("the runner refused the turn");
        }
        const input = withRuntimeDefaults(taken);
        await beginTurn(deps.conversations, conversationIdentity(input, id, { isolated: true, runner: undefined }), Date.now());
        const placement = worktreePlacement(
            deps,
            { input, conversationId: id, snapshot: { conversationId: id, index: 0 }, signal: undefined },
            {
                compose: (base, targets) => ensureComposedWorktree(deps, input, id, base, false, { fromParent: true, targets }),
                versionMain: async () => [],
                run: ({ cwd }) =>
                    (async function* (): AsyncGenerator<AgentEvent> {
                        await works(cwd);
                        yield { kind: "done" };
                    })(),
                settleLanding: () => {},
                resolveConflict: () => {},
            },
        );
        const frames: AgentEvent[] = [];
        for await (const frame of placedTurn(deps.conversations, id, placement)) {
            frames.push(frame);
        }
        return frames;
    };
    return { work, turn, checkoutOf: (id: string) => agentWorktrees.worktreeDir(id, "root") };
};

const landedIn = (frames: readonly AgentEvent[]): AgentEvent[] => frames.filter(({ kind }) => kind === "landed");
const HELD: AgentEvent[] = [{ kind: "landed", landed: false, held: true }];

test("a child's work stays on its own branch there, out of its parent's checkout, and is said finished on every turn it is owed", async () => {
    const { work, turn, checkoutOf } = await onRunner();
    await turn({ conversationId: "p1" }, (checkout) => writeFile(join(checkout, "parent.ts"), "the parent's, not landed\n"));
    const parentTip = await gitOut(checkoutOf("p1"), "rev-parse", "HEAD");

    const child = { conversationId: "sub-c1", actor: childActor("p1") };
    const first = await turn(child, async (checkout) => {
        // Cut from the main line, as the sandbox that sent it says it is.
        expect(await pathExists(join(checkout, "parent.ts"))).toBe(false);
        await writeFile(join(work, "app.ts"), "line one\nlanded meanwhile\n");
        await commit(work, "someone else's land");
        await gitOut(checkout, "reset", "-q", "--hard", "main");
        await writeFile(join(checkout, "child.ts"), "the child's\n");
    });
    expect(landedIn(first)).toStrictEqual(HELD);
    expect([await gitOut(checkoutOf("p1"), "rev-parse", "HEAD"), await gitOut(checkoutOf("p1"), "status", "--porcelain")]).toEqual([parentTip, ""]);

    // The sandbox that sent it lands only what the runner says is finished: a later turn that wrote nothing still owes the first one's.
    expect(landedIn(await turn(child, async () => {}))).toStrictEqual(HELD);
    expect(await gitOut(checkoutOf("sub-c1"), "diff", "--name-only", "main", "HEAD")).toBe("child.ts");
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
});
