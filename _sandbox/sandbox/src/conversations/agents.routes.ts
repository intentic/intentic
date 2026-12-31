import { documentsOf } from "./produced-files.js";
import { settleClone } from "./land/settle/nested-clone.js";
import { conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import { errorMessage } from "@intentic/base/errors";
import { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { FILED_QUOTES, matchOf, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { newRowId } from "@intentic/sandbox-contract/ids/row-ids";
import { implement, ORPCError } from "@orpc/server";
import { createArchiveReads } from "./archived-cards.js";
import { withBaseText } from "../agent/prompt/prompt-disclosure.js";
import { opt } from "../opt.js";
import { transcriptPageAnswer } from "./transcript-page-answer.js";
import { cancelWatchersFor } from "../agent/verification/watchers.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { deliverToListenerChannel } from "../extensions/listener/listener-deliver.js";
import { type FoundLine, quoted, type QuotedLine, unquoted } from "../sessions/search/search-index.js";
import { conversationLines, evidenceOf, matchLines } from "../sessions/search/transcript-search.js";
import { resolveRealWithin, resolveWithin } from "../workspace/files/workspace-files-paths.js";
import { copyIntoMain, ignoredSkipOf, namedIgnoredOutputs } from "../git/changes/ignored-outputs.js";
import { askAgainstRef, askBetweenRefs } from "../git/changes/changes-diff.js";
import { anchorOf } from "./land/agent-changes.js";
import { liveConflicts } from "./land/review/review.js";
import { createReviewReader } from "./land/review/review-cache.js";
import type { PersistedAgent } from "./registry/agents-store.js";
import { MAX_REACTION_KINDS } from "./registry/agents-registry.js";
import { standingsForRead } from "./standings-read.js";
import { endingOf } from "./registry/projection/turn-ending.js";
import { deleteForGood, purgeArchived } from "./registry/archive.js";
import { archivableNow, archiveOnPress, untilTurnEnds } from "./registry/archive-press.js";
import { STOP_WAIT_MS } from "../agent/run/frames/stop-grace.js";
import { speakerOf, spokenBy } from "../seams/turn-speaker.js";
import { landByHandLeased, landPressOf, settleByHand } from "./land/land-by-hand.js";
import { assignVerdict, fenceVerdict, isMemberAddress } from "./ownership.js";
import { pressOf } from "../auth/pressed.js";
import { ownerOf } from "../auth/principal.js";
import { framedSummary, listedTo, provenanceOf, visibleTo } from "../auth/fleet-scope.js";
import { agentLookups, refuseDeleting } from "./agent-lookups.js";
import { refuseUnlessHome } from "./home/home-conversation.js";
import { armKeepWarm, dropKeepWarm } from "../agent/run/turn/cache-keepwarm.js";
import { subagentTranscriptOf } from "../agent/subagents/subagent-transcript.js";
import { cancelFamily, familyOf } from "../agent/subagents/family/child-cancel.js";
import { draftRoutes } from "./drafts/drafts.routes.js";
import { notifyRoutes } from "./people/notify.routes.js";
import { readerOf } from "../auth/scope/read-markers.js";
import { autoApproveRoutes } from "./asks/auto-approve.routes.js";
import { cardStopRoutes } from "./card-stops.routes.js";
import { scratchRoutes } from "./scratch.routes.js";
import { createAgentQueuedFixes, queuedFixRoutes } from "./land/settle/queued-fixes.routes.js";
import { redoUndone } from "./land/undo/undo.js";
import { undoPressOf, undoRoutes } from "./land/undo/undo.routes.js";

import { movePressDeps, pressMoveHere } from "../loops/pressed-move.js";
import { answered } from "./left-open/left-open.js";
// Fleet routes: list/get the registry, review a worktree's delta against its recorded bases, land it, archive it, or
// discard it. Unknown id is NOT_FOUND; land/discard/archive on a running turn is CONFLICT, but an archive waits out a stop.

// What a search found in a conversation, none for one found by its title.
interface FoundIn {
    readonly entry: PersistedAgent;
    readonly evidence?: FoundLine | QuotedLine;
}

// Which matches come with their words: every one the board has a card for, and of the filed ones as many as the list under
// it draws, in the order it draws them (BeyondResults.vue): the words together before the words apart, the newest first.
const toQuote = (found: readonly FoundIn[], filed: number): readonly (FoundLine | QuotedLine)[] => {
    const evidenceIn = (rows: readonly FoundIn[]) => rows.flatMap(({ evidence }) => evidence ?? []);
    const { board = [], archive = [] } = Object.groupBy(found, ({ entry }) => (entry.archivedAt === undefined ? "board" : "archive"));
    const at = ({ entry }: FoundIn): number => entry.updatedAt || (entry.archivedAt ?? 0);
    const apart = ({ evidence }: FoundIn): number => (evidence?.apart === true ? 1 : 0);
    return [...evidenceIn(board), ...evidenceIn(archive.toSorted((a, b) => apart(a) - apart(b) || at(b) - at(a))).slice(0, filed)];
};

export const createAgentsRoutes = (services: Services) => {
    const i = implement(agentsContract).$context<OrpcContext>();
    // How each route reaches a conversation, its words or only its work (agent-lookups.ts).
    const { entryFor, workEntryFor, isolatedEntryOf, framed } = agentLookups(services, refuseUnlessHome);
    // Where a conversation's file diffs in one repository are read from: its checkout against the anchor its list is
    // counted from, or, once that checkout is retired, two refs of main's (`tip` set), the same seam as `diff`. `admits`
    // is the floor a path stands on either way.
    const diffReads = async (id: string, repo: string, context: OrpcContext) => {
        const entry = isolatedEntryOf(id, context);
        const composed = entry.placement.repos.find((held) => held.repo === repo);
        if (composed === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "repo not in this agent's composition" });
        }
        const main = services.agentWorktrees.mainDir(repo);
        const { branch } = entry.placement;
        if (!(await services.agentWorktrees.attached(entry.id, repo))) {
            const anchor = await anchorOf(entry.placement, main, main, branch, undefined, composed.base);
            return { dir: main, anchor, tip: branch, admits: async (path: string) => resolveWithin(main, path) !== undefined };
        }
        const dir = services.agentWorktrees.worktreeDir(entry.id, repo);
        return {
            dir,
            anchor: await anchorOf(entry.placement, dir, main, branch, undefined, composed.base),
            tip: undefined,
            // As it really lands, not only as spelled: the agent writes its checkout, and a folder link it left there
            // would otherwise lead the read of the working side out of it. A link at the name is shown as its own text.
            admits: async (path: string) => (await resolveRealWithin(dir, path, { entry: true })) !== undefined,
        };
    };
    // Every tab and panel showing a conversation asks for its review at once; one reading under way serves them all.
    const reviewsUnderway = new Map<string, Promise<AgentChanges>>();
    const reader = createReviewReader(services);
    const archiveFor = createArchiveReads(services);
    // A conflict fix pressed mid-turn, asked by the sandbox once the turn ends (land/settle/queued-fixes.ts).
    const queuedFixes = createAgentQueuedFixes(services);
    const notRunning = (id: string): void => {
        if (services.conversations.running(id)) {
            throw new ORPCError("CONFLICT", { message: "the agent's turn is running, wait for it to finish" });
        }
    };
    // Softer than notRunning: a land only reads the checkout, so it asks whether anyone is mid-sentence, not whether
    // the turn is alive. Parked on a question passes; genuine mid-write needs an explicit `force`.
    const landable = (id: string, force: boolean): void => {
        if (services.conversations.writing(id) && !force) {
            throw new ORPCError("CONFLICT", { message: "the agent is still writing, land again to apply its work as it stands" });
        }
    };
    // Recorded from the turn's `session` frame, not re-derived from where it ran: an isolated worktree is the workspace
    // root, so its path has no session. `sessionIdOf`, not `entry.sessionId`, flushed only at finish.
    const sdkSessionIdOf = (agent: Pick<PersistedAgent, "id" | "profile">): string | undefined =>
        capabilitiesOf(agent.profile.provider, agent.profile.harness).runtime === "claude-code" ? services.conversations.sessionIdOf(agent.id) : undefined;
    // The cards these ids show the caller, leaving out any gone or not theirs to see.
    const shownCards = (ids: readonly string[], context: OrpcContext): AgentSummary[] =>
        ids.flatMap((id) => {
            const summary = services.agents.get(id);
            return summary === undefined ? [] : (framedSummary(context.actor.reach, summary) ?? []);
        });
    // Merged with attention.routes.ts in router.ts, whose SandboxRouter type fails the build for a dropped handler.
    return {
        documents: i.documents.handler(async ({ input, context }) => ({ paths: await documentsOf(services, entryFor(input.id, context)) })),
        // Revision the roster was taken at, so the browser can tell this apart from a racing /events snapshot
        // (AgentsListSchema). Refreshes standings first, which is what makes a roster read self-healing, for as long as
        // a read waits on them (standingsForRead): a probe past it answers through the broadcast instead.
        list: i.list.handler(async ({ context }) => {
            await standingsForRead(services.agents);
            // Approvals ride along as `held`; approve/reject stay the automations routes' own verbs. A guest sees its
            // own conversations and no held wake: a wake is somebody else's automation.
            const caller = context.actor.reach;
            const now = Date.now();
            const agents = services.agents.list().flatMap((agent) => framedSummary(caller, agent, now) ?? []);
            const reads = conversationReader(caller, registryProvenance(services.agents));
            const held = caller.tier === "guest" ? [] : (await services.heldWakes.list()).filter((wake) => reads(wake.conversationId));
            return { agents, rev: services.agents.revision(), held };
        }),
        // Off `list` by construction, pulled on demand since /events never carries it; newest-archived first.
        archived: i.archived.handler(async ({ input, context }) => archiveFor(context.actor.reach, input)),
        // Answers over the live roster and the archive, since the board hides finished/archived agents from the live
        // list. Matches the title or either side's said lines; a title hit carries no snippet.
        search: i.search.handler(async ({ input, context, signal }) => {
            // Spaces at the ends are kept: they are part of what was asked for (agent-search.ts).
            const caseSensitive = input.caseSensitive === true;
            const term = searchTermOf(input.query);
            // Only what the caller may see: a snippet is a reading of the transcript, and even a bare id says a
            // conversation behind the fence matched the words. Entries, never cards: eight thousand cards were built here for
            // each keystroke, on the thread every stream runs on, to read their titles (2026-12-27).
            const entries = services.agents.ids().flatMap((id) => {
                const entry = services.agents.entry(id);
                return entry !== undefined && visibleTo(context.actor.reach, provenanceOf(entry)) ? [entry] : [];
            });
            // One query for the whole fleet, not a read per entry.
            const said = await services.saidIndex.search(term, "conversation", caseSensitive, { signal });
            const found = entries.flatMap((entry): FoundIn[] => {
                const title = entry.social.title?.text;
                if (title !== undefined && matchOf(title, term, caseSensitive) !== undefined) {
                    return [{ entry }];
                }
                // Write-lag overlay: prompts routed but not settled stay searchable before the index catches up.
                const evidence = evidenceOf(said.get(entry.id), matchLines(conversationLines(entry.id, []), term, caseSensitive));
                return evidence === undefined ? [] : [{ entry, evidence }];
            });
            const quotes = await quoted(services.saidIndex, term, caseSensitive, toQuote(found, input.quotes ?? FILED_QUOTES));
            const matches = found.map(({ entry: { id }, evidence }) => (evidence === undefined ? { id } : { id, snippet: quotes.get(evidence) ?? unquoted(evidence) }));
            // `indexing`: true means the backfill hasn't indexed everything yet, so this result can still grow.
            return { matches, scanned: entries.length, indexing: services.saidIndex.indexing() };
        }),
        get: i.get.handler(({ input, context }) => {
            const summary = services.agents.get(input.id);
            // Placed even while nobody follows the roster: a phone draws a notification from this card alone.
            const placed = summary?.board ?? services.agents.list().find((card) => card.id === input.id)?.board;
            return framed(context, summary === undefined ? undefined : { ...summary, ...opt("board", placed) });
        }),
        // Root-scoped: the workspace root is the working dir every turn saw, so restored paths match what streamed.
        // Answers for every agent from the daemon's own record (sessions/transcript-record.ts), not only ones a harness
        // keeps a readable session store for. `sessionId` is a separate lookup: which session the client should resume.
        transcript: i.transcript.handler(async ({ input, context }) => {
            const agent = entryFor(input.id, context);
            const sessionId = sdkSessionIdOf(agent);
            // Session/provider/account are the entry's own values, not the client's, which can disagree after a switch.
            return {
                ...(sessionId !== undefined
                    ? {
                          sessionId,
                          provider: agent.profile.provider,
                          harness: agent.profile.harness,
                          ...opt("account", agent.profile.account),
                      }
                    : {}),
                // How the last turn ended, so any tab opened later can offer the press the prior window kept to itself.
                ...opt("ending", endingOf(services, input.id)),
                ...(await transcriptPageAnswer(services, agent, input)),
            };
        }),
        // Fills in what `transcript` counted rather than carried. Off the record, so it answers for an archived
        // conversation too, unlike the subagent registry, which is an in-memory map.
        toolChildren: i.toolChildren.handler(async ({ input, context }) => ({ children: await services.transcripts.toolChildren(entryFor(input.id, context), input.toolId) })),
        // A subagent the conversation's runtime ran in-process, as a transcript of its own. Seen by whoever may see the
        // conversation whose turn it ran in, since its work is that conversation's.
        subagentTranscript: i.subagentTranscript.handler(async ({ input, context }) => {
            const parent = entryFor(input.id, context);
            return { messages: await subagentTranscriptOf(services, parent, sdkSessionIdOf(parent), input.subagentId) };
        }),
        // The turn's other half, which the transcript never carries. Absent for a conversation whose last turn predates
        // the record; the base's own text is filled in here rather than stored, since it belongs to the sandbox, not to
        // the conversation.
        systemPrompt: i.systemPrompt.handler(async ({ input, context }) => {
            entryFor(input.id, context);
            const recorded = await services.promptRecord.of(input.id);
            return recorded === undefined ? {} : { prompt: await withBaseText(recorded, services.workspace.root) };
        }),
        // Speaks as the agent: appends the user's words as an assistant row marked `placed` (human-only, never
        // agent-facing).
        // - clears the session so the next turn reseeds from the record instead of stale runtime memory
        // - runs under the rewind lease, not notRunning, so a resuming turn cannot race the clear
        // - a channel-origin conversation delivers outward before appending (a Visitor chat into the visitor's outbox,
        //   every other provider to its gateway); a failed delivery refuses the whole place
        place: i.place.handler(async ({ input, context }) => {
            const agent = entryFor(input.id, context);
            const origin = agent.identity.origin;
            const outcome = await services.conversations.withRewindLease(input.id, async () => {
                if (origin?.channelId !== undefined) {
                    let delivered: "delivered" | "no-gateway";
                    try {
                        delivered = await deliverToListenerChannel(services, origin, input.text);
                    } catch (error) {
                        throw new ORPCError("BAD_GATEWAY", { message: errorMessage(error) });
                    }
                    if (delivered === "delivered") {
                        // Outbound trail: same row an agent's own send leaves, so the feed shows the channel got it.
                        void services.activity
                            .append({
                                provider: origin.provider,
                                direction: "out",
                                type: "message.send",
                                channelId: origin.channelId,
                                content: input.text,
                                conversationId: agent.id,
                                ...opt("title", agent.social.title?.text),
                                origin,
                            })
                            .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
                    }
                }
                // Named here rather than by the record, so the window that placed it holds the row its next read brings.
                const rowId = newRowId();
                await services.transcripts.append(agent, [{ role: "assistant", text: input.text, placed: true, rowId }]);
                await services.conversations.send(input.id, { kind: "session-cleared" }).settled;
                return rowId;
            });
            if (outcome === undefined) {
                throw new ORPCError("CONFLICT", { message: "the agent's turn or a rewind holds this conversation, wait for it to finish" });
            }
            return { ok: true, rowId: outcome } as const;
        }),
        // Legal mid-turn: a title touches no worktree state, and the registry re-reads the entry at begin/finish.
        rename: i.rename.handler(async ({ input, context }) => {
            entryFor(input.id, context, "drive");
            const summary = await services.agents.setTitle(input.id, input.title, "user");
            if (summary === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: "title is empty" });
            }
            return framed(context, summary);
        }),
        // Legal mid-turn: the flag is read at completion, so flipping it mid-run holds this turn's work for review.
        autoLand: i.autoLand.handler(async ({ input, context }) => {
            isolatedEntryOf(input.id, context);
            return framed(context, await services.agents.setAutoLand(input.id, input.autoLand));
        }),
        // Uses `entryOf`, not `isolatedEntryOf`: every one of these walls hits a workspace chat too. The resume pass
        // re-polls often, so answering just after a dying turn answers for the very turn that bounced, and a limit's
        // window can be hours out, which is why the control also lives on the card and not only in an open transcript.
        // A NOT_FOUND covers both misses the registry can report: an unknown conversation, and an answer this ending
        // does not allow.
        breakPolicy: i.breakPolicy.handler(async ({ input, context }) => {
            entryFor(input.id, context);
            const summary = await services.agents.setBreakPolicy(input.id, input.ending, input.policy);
            if (summary === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "unknown agent, or an answer that ending cannot take" });
            }
            return framed(context, summary);
        }),
        // Legal on any conversation the reader may answer for, archived ones too: what a turn left open outlives the board.
        setAsideLeftOpen: i.setAsideLeftOpen.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            await services.agents.amendLeftOpen(entry.id, (held) => answered(held, input, Date.now()));
            return framed(context, services.agents.get(entry.id));
        }),
        // Legal on any conversation, mid-turn too: it is read as each turn is planned (agent/run/decide/proceed.ts).
        proceed: i.proceed.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            await services.agents.setProceed(entry.id, input.proceed);
            return framed(context, services.agents.get(entry.id));
        }),
        // Legal on any conversation, mid-turn too: it is read as each turn is placed (access/avoided-accounts.ts).
        avoidAccount: i.avoidAccount.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            await services.agents.setAvoidAccount(entry.id, input.account, input.avoid);
            return framed(context, services.agents.get(entry.id));
        }),
        // Legal on any conversation between turns; a refusal says why nothing can be kept, in words the press can show.
        keepWarm: i.keepWarm.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            if (input.until === null) {
                dropKeepWarm(services, entry.id);
            } else {
                const answer = armKeepWarm(services, entry.id, input.until);
                if ("refused" in answer) {
                    throw new ORPCError("CONFLICT", { message: answer.refused });
                }
            }
            return framed(context, services.agents.get(entry.id));
        }),
        // Isolated agents only, a workspace conversation has no land to ask for. Legal mid-turn, like `autoLand`; needs
        // a verified identity to attribute the request to.
        requestLand: i.requestLand.handler(async ({ input, context }) => {
            isolatedEntryOf(input.id, context);
            const by = ownerOf(context.identity);
            if (by === undefined) {
                throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to attribute the request to" });
            }
            return framed(context, await services.agents.requestLand(input.id, by, Date.now()));
        }),
        // Changes hands. Legal in every state, like a reaction: it says who answers for the work, not anything about it.
        assign: i.assign.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            if (context.identity === undefined) {
                throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to assign on behalf of" });
            }
            const verdict = assignVerdict(entry.social.owner, context.identity);
            if (verdict.kind === "forbidden") {
                throw new ORPCError("FORBIDDEN", { message: verdict.message });
            }
            const members = await services.members.list();
            if (!isMemberAddress(input.to, await services.ownerEmail(), members)) {
                throw new ORPCError("BAD_REQUEST", { message: `${input.to} is not a member of this sandbox` });
            }
            // The recipient's own fence, as the roster holds it; the sandbox owner is on no row and is unfenced.
            const fenced = fenceVerdict(entry.identity.areas, members.find((member) => member.email === input.to)?.areas, input.to);
            if (fenced.kind === "forbidden") {
                throw new ORPCError("FORBIDDEN", { message: fenced.message });
            }
            // A name is known only for the caller's own sign-in; a colleague named by address gets theirs from presence
            // on the board.
            const name = input.to === context.identity.email.toLowerCase() ? context.identity.name : undefined;
            return framed(context, await services.agents.assign(input.id, { email: input.to, ...opt("name", name) }, Date.now()));
        }),
        // The one write in this family a viewer may make (sandbox-contract protocol/member-reach.ts): a mark says something about the people
        // reading the board, not about the work. Legal in every state — mid-turn, archived, conflicted — since it
        // touches none of it.
        react: i.react.handler(async ({ input, context }) => {
            const entry = entryFor(input.id, context);
            const by = ownerOf(context.identity);
            if (by === undefined) {
                throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to attribute the reaction to" });
            }
            const kinds = new Set(entry.social.reactions.map((mark) => mark.emoji));
            if (input.on && !kinds.has(input.emoji) && kinds.size >= MAX_REACTION_KINDS) {
                throw new ORPCError("BAD_REQUEST", { message: `this conversation already carries ${MAX_REACTION_KINDS} different reactions` });
            }
            return framed(context, await services.agents.react(input.id, input.emoji, by, input.on, Date.now()));
        }),
        ...draftRoutes(i, services, { entryFor, framed }),
        ...notifyRoutes(i, services, { entryFor, framed }),
        ...autoApproveRoutes(i, services, { entryFor, framed }),
        ...cardStopRoutes(i, services, { entryFor, workEntryFor, framed }),
        ...queuedFixRoutes(i, services, queuedFixes, { isolatedEntryOf }),
        // Landed work taken back out with no turn (land/undo/undo.ts); `land` below is what puts it back.
        ...undoRoutes(i, services, notRunning, { isolatedEntryOf }),
        ...scratchRoutes(i, services, { isolatedEntryOf, notRunning }),
        // Each person's own marker (auth/scope/read-markers.ts): opening it, or marking everything read, clears the caller's
        // badges on their every device and nobody else's.
        seen: i.seen.handler(async ({ input, context }) => {
            entryFor(input.id, context);
            return framed(context, await services.agents.markSeen(input.id, readerOf(context.actor.reach), Date.now()));
        }),
        seenAll: i.seenAll.handler(async ({ context }) => {
            const caller = context.actor.reach;
            // "All" is every card the caller is shown, the archived ones too: for the owner, the whole fleet.
            await services.agents.markAllSeen(readerOf(caller), Date.now(), (entry) => listedTo(caller, provenanceOf(entry)));
            return { agents: services.agents.list().flatMap((agent) => framedSummary(caller, agent) ?? []), rev: services.agents.revision() };
        }),
        // Measured against main as it stands, not the last land's record. A committed row leaves the list; uncommitted
        // stays flagged `landed`; discarded-after-land goes back to unflagged.
        diff: i.diff.handler(({ input, context }) => {
            const entry = isolatedEntryOf(input.id, context);
            // Every tab and panel showing this conversation asks at once; the ones asking while a reading is under way
            // share it instead of each paying for the same git runs and counts.
            const underway = reviewsUnderway.get(entry.id);
            if (underway !== undefined) {
                return underway;
            }
            const reading = reader.review(entry).finally(() => reviewsUnderway.delete(entry.id));
            reviewsUnderway.set(entry.id, reading);
            return reading;
        }),
        // The verdict `diff` carries, by the same function, so the two cannot disagree; none of the review's line counts.
        conflicts: i.conflicts.handler(async ({ input, context }) => {
            const conflicts = await liveConflicts(services, isolatedEntryOf(input.id, context));
            return conflicts.length > 0 ? { conflicts } : {};
        }),
        // Reads the same rows `diff` filtered out to absorbed, from the pass `diff` just took, so the two routes can't
        // disagree and the history costs its `git log` alone.
        history: i.history.handler(async ({ input, context }) => await reader.history(isolatedEntryOf(input.id, context))),
        // Diffs from the same cumulative anchor as the list above, so a file can't drop out of its own row when it
        // lands, and another agent's synced-in work can't appear as this one's.
        fileDiff: i.fileDiff.handler(async ({ input, context }) => {
            const reads = await diffReads(input.id, input.repo, context);
            if (!(await reads.admits(input.path))) {
                throw new ORPCError("BAD_REQUEST", { message: "invalid path" });
            }
            return reads.tip === undefined
                ? services.git.fileDiff(reads.dir, input.path, reads.anchor)
                : services.git.refFileDiff(reads.dir, input.path, reads.anchor, reads.tip);
        }),
        // The same comparisons for a review reading ahead: where they are read from is found once for the lot. A path that
        // is refused comes back without a diff rather than failing the rest.
        fileDiffs: i.fileDiffs.handler(async ({ input, context }) => {
            const { dir, anchor, tip, admits } = await diffReads(input.id, input.repo, context);
            const asks = await Promise.all(
                input.paths.map(async (path) => ((await admits(path)) ? (tip === undefined ? askAgainstRef(path, anchor) : askBetweenRefs(path, anchor, tip)) : undefined)),
            );
            return services.git.fileDiffs(dir, asks);
        }),
        // Copied beside git, never staged: the main tree gets the file at the same path and the index never hears of it.
        // Each path is judged now, not as the review drew it: one that leaves the repository is a bad request, and one
        // that is no ignored file of the conversation's that main lacks or holds differently has changed since. One main
        // already holds as it is needs no copy.
        copyIgnored: i.copyIgnored.handler(async ({ input, context }) => {
            const entry = isolatedEntryOf(input.id, context);
            notRunning(input.id);
            if (!entry.placement.repos.some((composed) => composed.repo === input.repo)) {
                throw new ORPCError("NOT_FOUND", { message: "repo not in this agent's composition" });
            }
            if (!(await services.agentWorktrees.attached(entry.id, input.repo))) {
                throw new ORPCError("CONFLICT", { message: "this conversation's copy is gone, and the files it kept there went with it" });
            }
            const dir = services.agentWorktrees.worktreeDir(entry.id, input.repo);
            const main = services.agentWorktrees.mainDir(input.repo);
            const skip = await ignoredSkipOf(input.repo, services.agentWorktrees.mainDir("root"));
            const { outside, not, named } = await namedIgnoredOutputs(dir, main, input.paths, skip);
            if (outside.length > 0) {
                throw new ORPCError("BAD_REQUEST", { message: `outside the repository: ${outside.join(", ")}` });
            }
            if (not.length > 0) {
                throw new ORPCError("CONFLICT", { message: `not an ignored file this conversation wrote: ${not.join(", ")}` });
            }
            await copyIntoMain(dir, main, named);
            return { ok: true } as const;
        }),
        // A clone of its own the card names (TurnReach.stranded), folded into its repository or moved into the workspace.
        settleClone: i.settleClone.handler(async ({ input, context }) => settleClone(services, isolatedEntryOf(input.id, context), input)),
        // Manual land, the recovery path after a conflicted or aborted auto-land; same patch-apply mechanics.
        land: i.land.handler(async ({ input, context }) => {
            // A home-only member reaches this press only when their home lands by itself (sandbox-contract protocol/member-reach.ts), and only on it.
            const entry = isolatedEntryOf(input.id, context, "drive");
            landable(input.id, input.force === true);
            // A second press while one is in flight would rebase the worktree the first is reading; the card already
            // reads `landing`, so a refusal is all it needs.
            if (services.conversations.landing(input.id)) {
                throw new ORPCError("CONFLICT", { message: "this agent is already landing, wait for it to finish" });
            }
            // Land again on work its Undo took out: the branch let go of it, so what puts it back is the undo's own record.
            if (input.span === "cumulative" && input.mode !== "measure" && entry.landing.undone !== undefined) {
                return redoUndone(services, entry.id, await undoPressOf(services, context));
            }
            return landByHandLeased(services, entry, input.mode ?? "check", input.span ?? "outstanding", input.includeDocuments === true, landPressOf(context.identity));
        }),
        discard: i.discard.handler(async ({ input, context }) => {
            // Deleting it deletes what it said, so only someone who may read it may (agent-lookups.ts).
            entryFor(input.id, context);
            const entry = isolatedEntryOf(input.id, context);
            notRunning(input.id);
            // Read while the conversation exists, since its dispose takes the records of the children it supervises.
            const family = familyOf(services, [entry.id]);
            // A turn just over may still be unwinding in the checkout.
            await untilTurnEnds(services.conversations, entry.id, STOP_WAIT_MS);
            const { kept } = await deleteForGood(services, [entry.id], {
                quiet: async (id) => {
                    // Disarmed first, while the conversation exists: an outlived watch would target a removed id.
                    await cancelWatchersFor(id);
                    // Resources before worktree: a running shell or dev server must not be mid-write in a tree being deleted.
                    await services.reaper.reapConversation(id, { force: true });
                },
            });
            for (const one of kept) {
                throw "error" in one ? one.error : new ORPCError("CONFLICT", { message: `not deleted: ${one.refused}` });
            }
            // Its children stop once it is gone, so a stopped child's ending is said to nobody and its work lands as any
            // conversation's does, never into the checkout just removed. Their conversations stay.
            await cancelFamily(services, family, "discarded");
            return { ok: true } as const;
        }),
        // The work comes home first and the conversation follows it (runners/move/move-here.ts); refused rather than leaving
        // any of it on the runner, and while a turn or a rewind holds the conversation.
        moveHere: i.moveHere.handler(async ({ input, context }) => {
            const entry = workEntryFor(input.id, context, "drive");
            const pressed = pressOf(context.headers);
            const speaker = pressed === undefined ? speakerOf(context.actor) : { kind: "agent" as const, conversationId: pressed.conversationId };
            await pressMoveHere(movePressDeps(services), entry, { pressed, person: ownerOf(context.identity), starter: spokenBy(speaker) });
            return framed(context, services.agents.get(input.id));
        }),
        // Held work somebody brought in by hand, recorded as landed with nothing written (land/land-by-hand.ts).
        settle: i.settle.handler(async ({ input, context }) => {
            const entry = isolatedEntryOf(input.id, context);
            notRunning(input.id);
            await settleByHand(services, entry.id);
            return framed(context, services.agents.get(entry.id));
        }),
        // Archives exactly the ids named, the board's Clear included. Answers with what moved, not the roster, so
        // overlapping requests can't undo each other.
        archive: i.archive.handler(async ({ input, context }) => {
            for (const id of input.ids) {
                workEntryFor(id, context, "drive");
                // A stop under way is waited out (archive-press.ts); any other live turn refuses the press.
                if (!archivableNow(services.conversations, id)) {
                    notRunning(id);
                }
            }
            const { archived, failed } = await archiveOnPress(services, input.ids, Date.now, STOP_WAIT_MS);
            // Read after the archive: summaries carry a fresh archivedAt and revision; a failed id is only reported.
            return {
                moved: shownCards(archived, context),
                failed,
                rev: services.agents.revision(),
            };
        }),
        unarchive: i.unarchive.handler(async ({ input, context }) => {
            for (const id of input.ids) {
                workEntryFor(id, context, "drive");
            }
            refuseDeleting(services, input.ids);
            // No worktree restore: the next turn's ensure() rebuilds the checkout from the branch.
            await services.agents.clearArchived(input.ids);
            return {
                moved: shownCards(input.ids, context),
                rev: services.agents.revision(),
            };
        }),
        // Destructive: deletes everything filed away, branches included (purgeArchived). Archived run records go too,
        // since their steps must not point into an emptied archive.
        purge: i.purge.handler(async ({ context }) => {
            // The whole archive or nothing (purgeArchived), so a caller who cannot see all of it cannot empty it.
            if (services.agents.listArchived().some((agent) => !listedTo(context.actor.reach, agent))) {
                throw new ORPCError("FORBIDDEN", { message: "the archive holds conversations outside your folders; only someone who can see all of it can empty it" });
            }
            // Same disarm-before-delete as `discard`: an outlived watch would try to start a turn on a removed id.
            for (const summary of services.agents.listArchived()) {
                await cancelWatchersFor(summary.id);
            }
            const removed = await purgeArchived(services);
            for (const run of (await services.workflowRuns.list()).filter((candidate) => candidate.archivedAt !== undefined)) {
                await services.workflowRuns.forget(run.runId);
            }
            return { removed };
        }),
    };
};
