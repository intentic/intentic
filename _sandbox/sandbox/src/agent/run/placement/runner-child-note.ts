import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../../composition.js";
import { undoneNote } from "../../../conversations/land/undo/undone-note.js";
import { answeredNote } from "../../../conversations/left-open/answered-note.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { isIsolated, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { parentOfActor } from "../../../auth/principal.js";
import { type DispatchedChild, dispatchRemoteTurn, type FollowedLine, runnerPinsTurns } from "../../../runners/runner-dispatch.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { opt } from "../../../opt.js";
import { workspaceMemoryFiles } from "../../prompt/workspace-memory.js";
import { CHILDREN } from "../../subagents/child-records.js";
import { spawnDepthOf } from "../../subagents/children.js";
import { childNoteFor } from "../../subagents/starting/child-preamble.js";
import { worktreeFrame } from "./turn-placement.js";
import { followParentCheckout } from "./worktree-placement.js";

// A turn that runs on a runner, sent with the note a spawned child opens with (child-preamble.ts). The note is written
// here, where the child's record, its siblings and its parent are: the runner holds none of them, so the two children
// placed on a runner in the shinobi-society audit (2026-11-21) started without being told not to commit, where their
// artifacts go or how to report. Its instruction files are read off this sandbox's mirror of the checkout the runner
// works in, which holds the same files. The result schema its parent asked for travels the same way, on every turn of the
// child: the runner mounts the `result` tool from it and hands the tool's calls back here, to the child's record
// (agent/subagents/waiting/parent-forward.ts).
// A child cut from its parent's checkout (placement.parent: composed so only on a runner that pins turns, stream-agent.ts)
// follows that checkout here before each pull, and is pinned on the runner to where it then sits, so it starts on the
// work its parent had uncommitted as it spawned it, and later turns take what its siblings landed into the parent since.
// Until 2026-12-08 a runner's child was cut from the main line and never followed its parent: children on omen-runner
// kept reporting a checkout without the work their parent and its other children had uncommitted.

const runnerChildNote = async (services: Services, input: RoutedTurn, conversationId: string, worktree: ConversationWorktree): Promise<TurnNote | undefined> =>
    childNoteFor(
        { conversations: services.conversations, agents: services.agents, inFlight: services.inFlight, memoryFiles: workspaceMemoryFiles },
        {
            conversationId,
            prompt: input.prompt,
            sessionId: input.sessionId,
            root: worktree.cwd,
            start: worktree.cwd,
            runtime: capabilitiesOf(input.agent, input.harness).runtime,
            outputCleaners: (await services.sandboxSettings.get()).outputCleaners,
        },
    );

/** Whether a runner's mirror is cut from its parent's checkout as it is composed (conversation-context.ts `fromParent`):
 *  a spawned child's opening compose, on a runner that pins turns. The runner's hello is asked only then. */
export const mirrorOpensOnParent = (services: Services, conversationId: string, runner: string): boolean => {
    const entry = services.agents.entry(conversationId);
    return (
        entry !== undefined &&
        (worktreeOf(entry)?.repos.length ?? 0) === 0 &&
        parentOfActor(entry.identity.startedBy) !== undefined &&
        runnerPinsTurns(services, runner)
    );
};

// The repos of a child cut from its parent's checkout, each at the parent commit it sits on; undefined for any other
// conversation, which the runner rebases onto its main line as it always has.
const followedBase = (services: Services, conversationId: string): DispatchedChild["worktreeBase"] => {
    const entry = services.agents.entry(conversationId);
    return entry === undefined || !isIsolated(entry) || entry.placement.parent === undefined || entry.placement.repos.length === 0
        ? undefined
        : entry.placement.repos.map(({ repo, base }) => ({ repo, base }));
};

// What a person did about the conversation since its last reply with no message, which only this sandbox's record holds:
// landed work they undid (conversations/land/undo/undone-note.ts), what they answered of what it left open. One note, as a
// dispatched turn takes one.
const sinceLastReply = (services: Services, input: RoutedTurn): TurnNote | undefined => {
    const entry = services.agents.entry(input.conversationId);
    const [first, ...rest] = [undoneNote(entry), answeredNote(entry, input.prompt)].filter((note) => note !== undefined);
    return first === undefined ? undefined : { ...first, text: [first, ...rest].map(({ text }) => text).join("\n\n") };
};

// The note a dispatched turn is sent with, one at most: a spawned child's, or for a conversation a person answers, what they
// did since its last reply (conversations/left-open/ reads no child's closing, and a child's work lands in its parent).
const dispatchedNote = async (services: Services, input: RoutedTurn, worktree: ConversationWorktree): Promise<TurnNote | undefined> =>
    (await runnerChildNote(services, input, input.conversationId, worktree)) ?? sinceLastReply(services, input);

// What a spawned child's turn is sent with: its note, its parent's result schema, how deep it sits, and where it is
// pinned, each where it has one. Read after the pull, so the pin is where following the parent left the branch.
const dispatchedChild = async (services: Services, input: RoutedTurn, worktree: ConversationWorktree): Promise<DispatchedChild> => ({
    ...opt("note", await dispatchedNote(services, input, worktree)),
    ...opt("resultSchema", services.conversations.holdings(CHILDREN).get(input.conversationId)?.spec.result?.schema),
    ...opt("spawnDepth", spawnDepthOf(services.conversations, input.conversationId) || undefined),
    ...opt("worktreeBase", followedBase(services, input.conversationId)),
});

// The parent's checkout a child cut from it follows before each pull, said in a worktree frame where its branch moved.
const followedLine = (services: Services, conversationId: string, runner: string, worktree: ConversationWorktree): FollowedLine | undefined =>
    followedBase(services, conversationId) === undefined
        ? undefined
        : {
              follow: async () => {
                  const { synced, onto } = await followParentCheckout(services, conversationId, worktree);
                  return synced.length === 0 ? [] : [{ ...worktreeFrame(worktree, onto, true, synced, "turn-open"), remote: runner }];
              },
          };

/**
 * `dispatchRemoteTurn`, carrying a spawned child's opening note when this turn is one that opens with its brief, its
 * depth on every turn, its result schema on every turn of a child spawned with one, and for a child cut from its parent's checkout, that
 * checkout's newest work and the pin that keeps the runner on it.
 */
export const dispatchToRunner = (
    services: Services,
    input: RoutedTurn,
    runner: string,
    worktree: ConversationWorktree,
    signal: AbortSignal | undefined,
): AsyncGenerator<AgentEvent> =>
    dispatchRemoteTurn(services, input, runner, worktree, signal, () => dispatchedChild(services, input, worktree), followedLine(services, input.conversationId, runner, worktree));
