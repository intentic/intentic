import { oc } from "@orpc/contract";
import { streamOf } from "../protocol/routes.js";
import { z } from "zod";
import { AgentEventSchema } from "../events/agent-events.js";
import { AskNextMessageSchema, NextMessageStartSchema } from "../schemas/providers/handoff.js";
import {
    RunnerAttachSchema,
    RunnerCommandAttachSchema,
    RunnerCommandFrameSchema,
    RunnerCommandSchema,
    RunnerCommandStartSchema,
    RunnerDefinitionAppliedSchema,
    RunnerFactsSchema,
    RunnerHeldTurnSchema,
    RunnerMainLinesSchema,
    ReferenceShelfAskSchema,
    ReferenceShelfLinkWriteSchema,
    ReferenceShelfListSchema,
    ReferenceShelfPieceSchema,
    ReferenceShelfReadSchema,
    ReferenceShelfRemoveSchema,
    ReferenceShelfWriteSchema,
    RunnerNixOutcomeSchema,
    RunnerFeedFrameSchema,
    RunnerPresentationSchema,
    RunnerRevokeSchema,
    RunnerRulesSchema,
    RunnerStoppedSchema,
    RunnerSyncLineSchema,
    RunnerSyncSchema,
    RunnerTurnSchema,
} from "../protocol/doors/runner-protocol.js";
import { EditorContextSchema } from "../schemas/agent.js";
import { AgentReplySchema } from "../schemas/providers/plan-limits.js";
import { OkSchema } from "../schemas/shared.js";
import {
    BrowserPageActionInputSchema,
    MoveBrowserPageInputSchema,
    ReopenBrowserPageInputSchema,
    BrowserNameParamSchema,
    BrowserPageParamSchema, BrowsersListSchema, DesktopStateSchema, OpenBrowserInputSchema, OpenBrowserResultSchema } from "../schemas/terminal.js";
import { PortParamSchema } from "../schemas/ports.js";
import { TurnErrandSchema } from "../schemas/speaker.js";
import { RunnerCallerSchema, RunnerEditorPresenceSchema } from "../protocol/doors/runner-approvals.js";

// Files a message names, as bytes: the runner resolves no path of the parent's. `path` is workspace-relative.
const RunnerFilesSchema = z.array(z.object({ path: z.string().min(1), bytesBase64: z.string() }));

// What a runner can be asked, over the socket it opened; same inversion as deviceContract, the runner is the oRPC server,
// the parent the client. No `.route()`: the procedure path is the address. Typed throughout, unlike deviceContract's
// `mcp` hole, since a runner is the same daemon image as the parent, released together.
export const runnerContract = {
    // Hardware facts, refreshed on demand; parity facts (image, overlay hash) ride the hello, not this call.
    describe: oc.output(RunnerFactsSchema),
    // `pull` updates the checkout, `push` returns a turn's result; streamed since a first sync clones repos.
    syncWorkspace: oc.input(RunnerSyncSchema).output(streamOf(RunnerSyncLineSchema)),
    // Where the parent's main lines are, said as the runner connects and whenever one moves: the runner fetches what it lacks
    // on its own time, so the next turn's pull finds it there. Answered at once, before any of it is fetched; an older
    // runner lacks the procedure (NOT_FOUND), and each turn's pull fetches as before.
    followMainLines: oc.input(RunnerMainLinesSchema).output(OkSchema),
    // One turn in, the frames a local turn would produce out; the parent republishes them into the local pipeline.
    runTurn: oc.input(RunnerTurnSchema).output(streamOf(AgentEventSchema)),
    // The same turn's frames again, from `after` on, then live until it ends: how a parent whose socket dropped mid-turn
    // picks it back up. NOT_FOUND when the runner holds no turn for the conversation (it restarted, or is older than
    // this procedure); the parent then says the turn was lost and collects whatever its branch holds.
    attachTurn: oc.input(RunnerAttachSchema).output(streamOf(AgentEventSchema)),
    // What the runner holds for a conversation: asked before a new turn, so one that carried on after the parent lost it
    // is collected before its checkout is touched.
    heldTurn: oc.input(RunnerTurnSchema.pick({ conversationId: true })).output(RunnerHeldTurnSchema),
    // The reference shelf (/work/refs), served in bounded, digest-checked pieces rather than the git mirror, which
    // deliberately excludes that directory. Move here copies only absent top-level entries; writes preserve prior content.
    // `except` names the top-level entries the asker has, which are neither read nor listed.
    listReferenceShelf: oc.input(ReferenceShelfAskSchema).output(ReferenceShelfListSchema),
    readReferenceShelfFile: oc.input(ReferenceShelfReadSchema).output(ReferenceShelfPieceSchema),
    writeReferenceShelfFile: oc.input(ReferenceShelfWriteSchema).output(OkSchema),
    writeReferenceShelfLink: oc.input(ReferenceShelfLinkWriteSchema).output(OkSchema),
    removeReferenceShelfEntries: oc.input(ReferenceShelfRemoveSchema).output(OkSchema),
    // How many of the held turn's frames the parent has, said every few seconds while it relays them: the count a parent
    // that restarted mid-turn reads on from (`heldTurn().acked`), since its own count died with it.
    ackTurn: oc.input(RunnerAttachSchema).output(OkSchema),
    // A page a turn here showed (`show_page`), by the workspace path its `page` frame names: the page is filed in the
    // runner's own workspace, and the parent files a copy at the same path before relaying the frame, so the chat, which
    // reads pages from the parent, can draw it. NOT_FOUND for a path that is not a stored page; an older runner lacks the
    // procedure, and its pages stay on the runner.
    readPage: oc.input(z.object({ path: z.string().min(1) })).output(z.object({ html: z.string() })),
    // A picture a turn here showed (a screenshot, a generated image), by the workspace path its tool card names, read from
    // the runner's artifacts folder: the parent files a copy before relaying the card, as it does a page, since the chat
    // reads every picture from the parent and neither the relay nor the branch's push carries that folder. `have` is the
    // sha256 of a file the parent already holds at that path; the answer then carries no bytes when the runner's file is
    // the same. NOT_FOUND for a path outside the artifacts folder or no file there, PAYLOAD_TOO_LARGE past the cap; an
    // older runner lacks the procedure, and its pictures stay on the runner.
    // `conversationId` asks for a file in that conversation's checkout instead (a picture a turn Read from its own tree,
    // `path` relative to the checkout), which the parent files under the artifacts folder's `runner/<id>/`; an older runner
    // ignores it and answers NOT_FOUND, the path being outside its artifacts folder. `offset` and `length` ask for one
    // piece of a file past a socket frame (up to 512 MiB in all), answered with the whole file's `size`; an older runner
    // ignores them and answers the whole file, or PAYLOAD_TOO_LARGE. `have` is compared with the whole file either way.
    // The first piece (offset 0) carries the whole file's `sha256`, which the parent checks the assembled copy against.
    readArtifact: oc
        .input(
            z.object({
                path: z.string().min(1),
                have: z.string().optional(),
                conversationId: z.string().min(1).optional(),
                repo: z.string().min(1).optional(),
                offset: z.number().int().nonnegative().optional(),
                length: z.number().int().positive().optional(),
            }),
        )
        .output(z.object({ bytesBase64: z.string().optional(), size: z.number().optional(), sha256: z.string().optional(), mode: z.number().int().optional() })),
    // The files in the runner's artifacts folder modified within the last `withinMs` (a duration, so neither machine's
    // clock is read against the other's), the person's uploads and pages left out: what a turn here left there (a PDF, a
    // video, a trace), swept home by the parent before it relays the turn's `done` and fetched with `readArtifact`. An
    // older runner lacks the procedure (NOT_FOUND), and those files stay on the runner.
    listArtifacts: oc
        .input(z.object({ withinMs: z.number().int().positive() }))
        .output(z.object({ files: z.array(z.object({ path: z.string().min(1), size: z.number(), mtimeMs: z.number(), mode: z.number().int() })) })),
    // The ignored deliverables a conversation's checkout holds that its main tree does not, read back with readArtifact
    // under the same conversation id and repo. Paths are repository-relative; metadata includes the executable mode. `more`
    // counts, whatever their age, the ones past what a listing holds.
    listOutputs: oc
        .input(z.object({ conversationId: z.string().min(1), withinMs: z.number().int().positive() }))
        .output(z.object({ files: z.array(z.object({ repo: z.string().min(1), path: z.string().min(1), size: z.number(), mtimeMs: z.number(), mode: z.number().int() })), more: z.number().int().positive().optional() })),
    // One piece of the `index`th video or audio file a stored page here streams (`show_page` media, agent/pages/page-media.ts),
    // served only while the page's manifest verifies under this runner's own key and the file is still the one shown. The
    // parent copies each into its artifacts folder and re-signs the manifest for its copies before filing the page.
    // NOT_FOUND for anything else; an older runner lacks the procedure, and its pages' media plays nowhere, as before.
    readPageMedia: oc
        .input(
            z.object({
                page: z.string().min(1),
                index: z.number().int().nonnegative(),
                offset: z.number().int().nonnegative(),
                length: z.number().int().positive(),
            }),
        )
        // The first piece (offset 0) carries the file's `sha256`, as `readArtifact` does.
        .output(z.object({ bytesBase64: z.string(), size: z.number(), sha256: z.string().optional() })),
    // Returns `applied` rather than throwing: a missing id is an ordinary race, same as local NOT_FOUND. `files` carries
    // the bytes of the files an answer attaches (a question's own-words answer), written at their workspace paths before
    // the answer applies, since the runner resolves no path of the parent's; an older runner ignores it. `caller` is the
    // identity the parent verified, never one the runner asserted back. `standingConversationId` says this exact card
    // accepted a conversation-wide yes, which the parent then records with its verified caller. `refused` is why a card
    // that still waits did not take this person's answer.
    reply: oc
        .input(AgentReplySchema.and(z.object({ files: RunnerFilesSchema.optional(), caller: RunnerCallerSchema.optional() })))
        .output(z.object({ applied: z.boolean(), standingConversationId: z.string().optional(), refused: z.string().optional() })),
    // The parent's editor activity, pushed on connect and as it changes. Away answers on the runner use this snapshot,
    // never the runner's own editor connections (there normally are none). An older runner lacks the door and is left
    // with its previous fail-closed behaviour.
    editorPresence: oc.input(RunnerEditorPresenceSchema).output(OkSchema),
    // Attachments/editor context travel uncomposed: the note must build against the runner's own workspace root. `files`
    // carries the bytes of what attachments and mentions name, written before the steer applies. `voice` (default
    // "person"), `outside` and `errand` say whose words they are when not the person's: an agent's message to a working
    // child, a wake, a page's error report. An older runner ignores all four, and takes every steer as the person's.
    steer: oc
        .input(
            z.object({
                conversationId: z.string().min(1),
                text: z.string(),
                attachments: z.array(z.string()).optional(),
                mentions: z.array(z.string()).optional(),
                editorContext: EditorContextSchema.optional(),
                voice: z.enum(["person", "sandbox", "agent"]).optional(),
                outside: z.string().optional(),
                errand: TurnErrandSchema.optional(),
                files: RunnerFilesSchema.optional(),
            }),
        )
        .output(z.object({ applied: z.boolean(), invalid: z.string().optional() })),
    // REPLACE semantics: a key the definition omits returns to its default, unlike the owner apply's merge-beside.
    applyDefinition: oc.input(z.object({ toml: z.string() })).output(RunnerDefinitionAppliedSchema),
    // The parent's settings, privacy shield and guardrails, which replace this runner's: said on every connect, when one
    // changes, and before every turn. Only asked of a runner whose hello names `parent-rules`.
    followRules: oc.input(RunnerRulesSchema).output(OkSchema),
    // What the runner calls itself on its machine and whose it is, said on every connect and after a rename; the runner
    // keeps it where its machine's `ic sandbox list` reads a sandbox's name. An older runner lacks it (NOT_FOUND), and
    // stays listed by its slug.
    present: oc.input(RunnerPresentationSchema).output(OkSchema),
    // The parent's Nix declaration (`.intentic/config/nix/`, by path inside that folder), which no pull carries: it is
    // untracked. Said on every connect and when it changes; the runner keeps it and builds the packages its profile
    // lacks, where its disk has room for `profileBytes`, what the parent's own profile takes. An older runner lacks the
    // procedure (NOT_FOUND) and gets no work nobody placed while its profile lacks packages.
    declareNix: oc
        .input(z.object({ files: RunnerFilesSchema, profileBytes: z.number().int().nonnegative().optional() }))
        .output(RunnerNixOutcomeSchema),
    // Measure a trim of a Claude Code session where that session actually lives, for the parent's hand-off offer.
    estimateTrim: oc
        .input(z.object({ conversationId: z.string().min(1), sessionId: z.string().min(1), contextTokens: z.number().int().nonnegative().optional() }))
        .output(z.object({ estimate: z.object({ tokens: z.number(), cleared: z.number(), overhead: z.number() }).optional() })),
    // What a conversation's next message would start from, read where its session is, for the parent's composer: the runner
    // trims a cold session as its own turn opens, so it alone says whether it will. An older runner lacks it (NOT_FOUND) and
    // the composer says nothing; the turn is trimmed there all the same.
    nextMessage: oc.input(AskNextMessageSchema).output(NextMessageStartSchema),
    // Commit the conversation's current worktree state on the runner, for a mid-turn steer bookmark the parent can trust.
    checkpoint: oc
        .input(z.object({ conversationId: z.string().min(1) }))
        .output(
            z.object({
                checkpoint: z
                    .union([
                        z.object({ kind: z.literal("tree"), snapshot: z.string().min(1) }),
                        z.object({ kind: z.literal("worktree"), repos: z.array(z.object({ repo: z.string(), base: z.string().min(1) })).min(1) }),
                    ])
                    .optional(),
            }),
        ),
    // Stop the running turn; the parent's stop button reaching through.
    interrupt: oc.input(RunnerTurnSchema.pick({ conversationId: true })).output(OkSchema),
    // One shell line the parent offloaded (settings `offload`), run against a snapshot of the parent's tree; its output
    // streams back as it comes, then its exit with what it changed. An older runner lacks this procedure, which the
    // parent reads as "can't take it" and runs the line itself. A runId the runner already holds is followed from its
    // first frame, never run twice.
    runCommand: oc.input(RunnerCommandStartSchema).output(streamOf(RunnerCommandFrameSchema)),
    // A run sent with `reattach`, its frames again from `after` on and then live to its exit: how a parent whose socket
    // dropped mid-run reads on. NOT_FOUND when the runner holds no such run (it restarted, or let the run go once nobody
    // followed it). Only asked of a runner whose hello names `held-commands`.
    attachCommand: oc.input(RunnerCommandAttachSchema).output(streamOf(RunnerCommandFrameSchema)),
    // The parent has a held run's exit: the run is collected, and its tree goes back to the runner's pool. Unasked, the
    // runner lets the run go once nobody has followed it for a while.
    ackCommand: oc.input(RunnerCommandSchema.pick({ runId: true })).output(OkSchema),
    // Stops an offloaded line and everything it started; the parent's stop reaching through.
    cancelCommand: oc.input(RunnerCommandSchema.pick({ runId: true })).output(OkSchema),
    // Liveness driven by the parent: keepalive and gone-detection in one.
    ping: oc.output(OkSchema),
    // LIVE VIEWS (2026-11-23): what the parent's editor shows of a conversation running here, beside the views netd carries
    // down the uplink (a terminal, a browser's or the desktop's picture). Each degrades on an older runner, which lacks the
    // procedure (NOT_FOUND): the parent then shows what it has, as before.
    // The stream the parent opens each time this runner connects: every conversation's jobs and watches, then each change,
    // and a word when the browsers or the desktop changed (runner-protocol.ts RunnerFeedFrameSchema).
    feed: oc.output(streamOf(RunnerFeedFrameSchema)),
    // This runner's browser windows, as its own `system.browsers` lists them; the parent namespaces their names.
    browsers: oc.output(BrowsersListSchema),
    // The window acts the parent's browser routes forward for one of this runner's windows, by the runner's own name.
    openBrowser: oc.input(OpenBrowserInputSchema).output(OpenBrowserResultSchema),
    closeBrowser: oc.input(BrowserNameParamSchema).output(OkSchema),
    closeBrowserPage: oc.input(BrowserPageParamSchema).output(OkSchema),
    // This runner's desktop, as its own `system.desktop` says; starts nothing.
    desktop: oc.output(DesktopStateSchema),
    // A person's stops on a runner conversation's card, applied here where the job or watch lives; `stopped` false when
    // nothing was left to stop. Naming no watch disarms them all.
    stopJob: oc.input(z.object({ conversationId: z.string().min(1), jobId: z.string().min(1) })).output(RunnerStoppedSchema),
    stopWatching: oc.input(z.object({ conversationId: z.string().min(1), watchId: z.string().optional() })).output(RunnerStoppedSchema),
    // Whether a port here may be previewed through the parent: something listens on it, reachable on loopback, and it is
    // not a browser's DevTools port. A refusal is answered, with the reason the parent's own forward would give, never
    // thrown: a NOT_FOUND is only ever an older runner without the door. `absent` is the refusal of a port with nothing on
    // it; `socket` and `marks` are what the parent knows a forwarded server by, over its restarts and not past them.
    vetPort: oc
        .input(PortParamSchema)
        .output(z.object({ refused: z.string().optional(), absent: z.boolean().optional(), socket: z.string().optional(), marks: z.array(z.string()).optional() })),
    // The parent revoked a member's access (or everyone's): the picture sockets and tokens this runner's castd holds are
    // ended, as the parent's own are; the parent's netd already closed every view it carried for them.
    revoke: oc.input(RunnerRevokeSchema).output(OkSchema),
    // A tab's own menu and the strip's drag on one of this runner's windows, by its own name (`system.reopenBrowserPage`,
    // `moveBrowserPage`, `browserPageAction` there): answers the tab acted on or opened, nothing for a move.
    browserTab: oc
        .input(
            z.union([
                ReopenBrowserPageInputSchema.extend({ op: z.literal("reopen") }),
                MoveBrowserPageInputSchema.extend({ op: z.literal("move") }),
                BrowserPageActionInputSchema.extend({ op: z.literal("action") }),
            ]),
        )
        .output(OpenBrowserResultSchema.partial()),
};
