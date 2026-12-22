import type { Services } from "../../../composition.js";
import type { RoleModelProgress } from "../../../agent/models/role-model.js";
import { type RoleAnswer, sentenceReason } from "../../../engines/role-answer.js";
import { withAgentExecution } from "../../../workload/agent-execution.js";
import {
    cleanBreakingNote,
    cleanCommitSubject,
    cleanReleaseNote,
    commitSubjectFlaw,
    type RepoDiff,
    sizedCommitMessagePrompt,
} from "../../../git/ops/commit-message.js";

// The one ask behind a land's commit message, whichever moment makes it: at the land (landed-subject.ts), or ahead of it
// while the work waits on its branch (draft-ahead.ts).

/** A change as its message is written from it. */
export interface MessageSource {
    readonly diffs: readonly RepoDiff[];
    // What the change takes off the wire contract; non-empty is what forces a Breaking-Note rather than merely allowing one.
    readonly removed: readonly string[];
    // Whether any repo it spans keeps a changelog, the same 'any, not all' rule the commit box follows.
    readonly wantsNote: boolean;
}

// Everything one reply carries in one read: the subject plus its two optional trailers, so callers get one value
// instead of parsing the raw reply three times.
export interface DraftedMessage {
    readonly subject: string;
    readonly note: string;
    readonly breaking: string;
}

// Ceiling past which a reply is a runaway answer, not an overrun subject; refused replies route to the next model.
const SUBJECT_MAX_WORDS = 20;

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

/** The recent subjects a message is judged against: one it copies describes another change. */
export const recentSubjects = (diffs: readonly RepoDiff[]): string[] => diffs.flatMap((diff) => diff.subjects);

/** Whether a message about these repos should carry a release note. */
export const wantsNoteFor = async (services: Pick<Services, "sandboxSettings">, repos: readonly string[]): Promise<boolean> => {
    const { changelogRepos } = await services.sandboxSettings.get();
    return repos.some((repo) => changelogRepos.includes(repo));
};

/** Asks the commit-message model for `id`'s message. Diff only, no title: a title-plus-diff answer tends to write the
 *  title back verbatim, poisoning the commit. */
export const askLandingMessage = async (
    services: Services,
    id: string,
    { diffs, removed, wantsNote }: MessageSource,
    options: { readonly onProgress: RoleModelProgress; readonly signal: AbortSignal; readonly ahead?: true },
): Promise<DraftedMessage> => {
    const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
        services.perf.track("landing.subject", { agent: id, repos: diffs.length, ...(options.ahead === true ? { step: "ahead" } : {}) }, () =>
            services.turnEngine.askRoleModel(
                services,
                execution,
                `commit-message`,
                // Sized per rung rather than built once: the patch budget is the largest thing any helper sends, and a
                // model on a small window gets a clipped diff instead of a prompt it has to refuse.
                { prompt: (room) => sizedCommitMessagePrompt(room, diffs, wantsNote, removed), answer: messageAnswer(wantsNote, recentSubjects(diffs)) },
                options.signal,
                // The land's own conversation: a provider the owner let read it reads the diff it made too.
                { onProgress: options.onProgress, conversationId: id },
            ),
        ),
    );
    return value;
};
