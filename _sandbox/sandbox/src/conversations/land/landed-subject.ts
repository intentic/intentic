import { errorMessage } from "@intentic/base/errors";
import { declaredAllows, declaredTestNote } from "@intentic/sandbox-contract/state/landed-commit";
import type { LandedMessageDraft, LandedMessageStep } from "@intentic/sandbox-contract/schemas/agents";
import { type RoleAnswer, sentenceReason } from "../../engines/role-answer.js";
import type { RoleModelAttempt } from "../../agent/models/role-model.js";
import type { Services } from "../../composition.js";
import { AgentDomainRefusedError, withAgentExecution } from "../../workload/agent-execution.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import {
    cleanBreakingNote,
    cleanCommitSubject,
    cleanReleaseNote,
    commitSubjectFlaw,
    fallbackBreakingNote,
    markSubjectBreaking,
    type RepoDiff,
    sizedCommitMessagePrompt,
} from "../../git/ops/commit-message.js";
import { claimedContractShrink } from "../../git/changes/contract-shrink.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { reposOf } from "../registry/agents-store.js";
import { opt } from "../../opt.js";

// The commit subject read off the code at land time, not the frozen session title (which describes the ask, not the
// change). Read through the same collectRepoDiff a real commit uses, so the two agree. Ordinary draft failures may
// fall back at the caller; an execution-domain refusal must propagate unchanged.

// Past this many repos the per-repo patch budget is too thin to say anything; caps one runaway land's prompt.
const MAX_REPOS = 12;

// One repo's still-claimed paths, described as the eventual commit would, plus what they'd remove from the wire
// contract. Undefined when nothing is claimed (nothing landed, or history already absorbed it).
const claimedDiff = async (services: Services, id: string, repo: string): Promise<{ diff: RepoDiff; removed: string[] } | undefined> => {
    const dir = services.agentWorktrees.mainDir(repo);
    const origins = await services.agentOrigins.forRepo(repo, dir);
    const paths = Object.entries(origins)
        .filter(([, ids]) => ids.includes(id))
        .map(([path]) => path);
    if (paths.length === 0) {
        return undefined;
    }
    // `paths`, not `all`: this is one agent's landed work in a tree that may hold others' too.
    return { diff: await services.git.collectRepoDiff(repo, dir, { paths }), removed: await claimedContractShrink(dir, paths) };
};

// Ceiling past which a reply is a runaway answer, not an overrun subject; refused replies route to the next model.
const SUBJECT_MAX_WORDS = 20;

// Everything one reply carries in one read: the subject plus its two optional trailers, so callers get one value
// instead of parsing the raw reply three times.
interface DraftedMessage {
    readonly subject: string;
    readonly note: string;
    readonly breaking: string;
}

// Subject decides if the reply was worth anything; the two trailers are optional (most commits earn neither), so their
// absence isn't a failure, but a missing subject is.
export const messageAnswer = (wantsNote: boolean, recent: readonly string[] = []): RoleAnswer<DraftedMessage> => ({
    what: `a commit subject`,
    read: (reply) => ({
        subject: cleanCommitSubject(reply),
        note: wantsNote ? cleanReleaseNote(reply) : ``,
        breaking: cleanBreakingNote(reply),
    }),
    // Refused like any other unusable answer, so the ask moves to the next model rather than committing it.
    unusable: ({ subject }) => sentenceReason(`a commit subject`, subject, SUBJECT_MAX_WORDS) ?? commitSubjectFlaw(subject, recent),
});

// Sentence rides the changelog gate only when nothing was detected; a detected shrink always keeps one (CI's
// contract-shrink check reads it), falling back to a generated sentence if the model wrote none.
const breakingNote = (removed: readonly string[], written: string, wantsNote: boolean): string => {
    if (removed.length > 0) {
        return written === `` ? fallbackBreakingNote(removed) : written;
    }
    return wantsNote ? written : ``;
};

// The trailers the conversation's last word ended with, each a declaration it made on purpose: a `Test-Note:` for a test
// it weakened (the assertion ratchet reads it), and `Allow: <check> — <reason>` lines for exceptions a check should
// grant its change (CI's push check reads them: _tools/scripts/verify/verify-push.mjs, which CI's quick job runs on
// every push). Copied into the landed commit, where those readers look.
export const conversationTrailers = async (
    services: Services,
    entry: PersistedAgent,
): Promise<{ readonly testNote?: string; readonly allows?: readonly string[] }> => {
    let said: string | undefined;
    try {
        said = await services.transcripts.lastSaid(entry);
    } catch (error) {
        // An unreadable transcript declares nothing, and must not cost the land its subject.
        services.logger.debug({ err: error, agent: entry.id }, "landed subject: the conversation's last word could not be read");
        return {};
    }
    if (said === undefined) {
        return {};
    }
    const allows = declaredAllows(said);
    return { ...opt("testNote", declaredTestNote(said)), ...opt("allows", allows.length === 0 ? undefined : allows) };
};

// One walk attempt restated in the report's own shape, the same fact.
const step = (attempt: RoleModelAttempt): LandedMessageStep => ({
    provider: attempt.choice.provider,
    model: attempt.choice.model,
    status: attempt.status,
    ...(attempt.at === undefined ? {} : { at: attempt.at }),
    ...(attempt.ms === undefined ? {} : { ms: attempt.ms }),
    ...(attempt.reason === undefined ? {} : { reason: attempt.reason }),
});

// No-op when there's nothing to say; a failed draft is reported and rethrown to its detached caller. The land's own
// response must not wait on this cheap-model call.
export const describeLanding = async (services: Services, id: string): Promise<void> => {
    const entry = services.agents.entry(id);
    if (entry === undefined) {
        return;
    }
    // Checked here, before a 'writing...' chip goes up, so an owner who disabled the model gets silence, not a failure.
    if (!(await services.turnEngine.roleModelIsSet(services, `commit-message`))) {
        return;
    }
    // Report opens with the diff itself as the started fact; later beats replace the whole report, never diff it.
    let draft: LandedMessageDraft = { startedAt: Date.now(), steps: [] };
    const publish = (next: LandedMessageDraft): void => {
        draft = next;
        services.agents.setLandedMessageDraft(id, draft);
    };
    const ended = (outcome: `written` | `failed`, reason?: string): void =>
        publish({ ...draft, outcome, ...(reason === undefined ? {} : { reason }), finishedAt: Date.now() });
    publish(draft);
    // Everything after the report goes up sits inside the try: a throw reading the diff must end it as failed, or it
    // reads as still writing until the next restart.
    try {
        const claims = (await Promise.all(reposOf(entry).slice(0, MAX_REPOS).map((composed) => claimedDiff(services, id, composed.repo)))).filter(
            (claim) => claim !== undefined,
        );
        if (claims.length === 0) {
            // Nothing left to describe once history absorbed the claim; withdraw the report rather than leave noise.
            services.agents.setLandedMessageDraft(id, undefined);
            services.events.publish("landing.described", { conversationId: id, outcome: "withdrawn" });
            return;
        }
        const diffs = claims.map((claim) => claim.diff);
        // Non-empty is what forces a Breaking-Note rather than merely allowing one (commitMessagePrompt).
        const removed = claims.flatMap((claim) => claim.removed);
        // Asked for when any spanned repo keeps a changelog, the same 'any, not all' rule the commit box follows.
        const { changelogRepos } = await services.sandboxSettings.get();
        const wantsNote = diffs.some((diff) => changelogRepos.includes(diff.repo));
        // Diff only, no title: a title-plus-diff answer tends to write the title back verbatim, poisoning the commit.
        // Each walk beat publishes immediately; the outcome (`ended`) is written last, after the sentence is already live.
        const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
            services.perf.track("landing.subject", { agent: id, repos: diffs.length }, () =>
                services.turnEngine.askRoleModel(
                    services,
                    execution,
                    `commit-message`,
                    // Sized per rung rather than built once: the patch budget is the largest thing any helper sends, and a
                    // model on a small window gets a clipped diff instead of a prompt it has to refuse.
                    { prompt: (room) => sizedCommitMessagePrompt(room, diffs, wantsNote, removed), answer: messageAnswer(wantsNote, diffs.flatMap((diff) => diff.subjects)) },
                    new AbortController().signal,
                    // The land's own conversation: a provider the owner let read it reads the diff it made too.
                    { onProgress: (attempts) => publish({ ...draft, steps: attempts.map(step) }), conversationId: id },
                ),
            ),
        );
        // `!` is forced whenever a shrink was detected, not trusted from the model: release tooling majors on it.
        const subject = removed.length > 0 ? markSubjectBreaking(value.subject) : value.subject;
        // Usability is judged inside the ask now (messageAnswer); reaching this line already means a usable subject.
        const breaking = breakingNote(removed, value.breaking, wantsNote);
        const { testNote, allows } = await conversationTrailers(services, entry);
        // Broadcasts synchronously, so an already-open panel's chip updates with no separate request.
        await services.agents.setLandedSubject(id, {
            subject,
            ...opt("note", value.note === `` ? undefined : value.note),
            ...opt("breaking", breaking === `` ? undefined : breaking),
            ...opt("testNote", testNote),
            ...opt("allows", allows),
        });
        // Sentence lands on the card before the report says so (ordering note above).
        ended(`written`);
        // A commit queued on this message goes now (git/ops/queued-commits.ts), reading the sentence off the card.
        services.events.publish("landing.described", { conversationId: id, outcome: "written" });
        // For an archived agent, whose card is off the roster: nothing else would refresh its review chip.
        publishRuntimeChange("landings");
    } catch (error) {
        // Chain ran dry, or nothing was connected; steps carry each model's words, this is for a one-line surface.
        ended(`failed`, errorMessage(error));
        services.events.publish("landing.described", { conversationId: id, outcome: "failed" });
        // Failed before any model was asked: reading the change (2026-12: git crashing in its own index preload,
        // @intentic/base/git pathspecs.ts, failed drafts this way for weeks, seen only at its caller's debug level) or the
        // job's own setup. A walk that asked is logged by the walk; a refused execution domain, by this one's caller.
        if (draft.steps.length === 0 && !(error instanceof AgentDomainRefusedError)) {
            services.logger.warn({ err: error, agent: id }, "landed subject: the draft failed before any model was asked");
        }
        throw error;
    }
};
