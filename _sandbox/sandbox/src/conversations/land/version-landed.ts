import { sharedTitleOf } from "../seal/seal-family.js";
import { landedCommitMessage } from "@intentic/sandbox-contract/state/landed-commit";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { sleep } from "@intentic/base/async";
import type { Services } from "../../composition.js";
import { AgentDomainRefusedError } from "../../workload/agent-execution.js";
import { commitOnly } from "../../git/changes/changes-index.js";
import { headSha } from "../../git/changes/changes.js";
import { committableSubject, commitSubjectFlaw, markSubjectBreaking } from "../../git/ops/commit-message.js";
import { type CommitSigner, withConversationTrailer, withOwnEditsTrailer, withTrailers } from "../../git-identity.js";
import { attributionFor, memberOfConversation } from "../../git/attribution/commit-attribution.js";
import { isProjectFolderRepo } from "../../git/remote/project-repo.js";
import { commitWorktreeRemainder } from "../../git/remote/root-repo.js";
import { standing } from "../../rules/rules.js";
import { reposOf, type PersistedAgent } from "../registry/agents-store.js";
import { landMarksOf } from "../registry/land-marks.js";
import { pushLanded } from "./settle/push-landed.js";
import { conversationTrailers, describeLanding } from "./message/landed-subject.js";
import { rederiveSettled, withRederivedRepo } from "./rederive.js";
import { claimedPaths } from "./origins.js";
import { ownEditsMessage } from "./saves/main-tree-dirt.js";

// The `version-landed` built-in at `agent.landed`: keeps the main tree committed for a person who never commits.
// Worktrees are cut from HEAD (worktrees.ts `snapshot`) and the pre-turn sync rebases onto HEAD, so a land left
// uncommitted is invisible to every later agent. Two moments close that: right after a land, its claimed paths are
// committed under the subject drafted for it; right before an isolated turn starts, whatever else is dirty in the
// main tree (the owner's own edits) is committed too, so the assistant reads what its owner wrote. A hands-off sandbox
// adds two more: the owner's edits once the tree goes quiet (saves/quiet-save.ts), and a main-tree turn's work as it ends
// (saves/main-turn-version.ts).

const VERSION_BUILTIN = "version-landed";

// The standing rule, if the owner has one; a disabled or absent rule leaves every commit to the owner.
export const versionRuleOf = (rules: readonly Rule[]): Rule | undefined =>
    standing(rules, "agent.landed").find((rule) => rule.action.kind === "builtin" && rule.action.name === VERSION_BUILTIN);

// A home conversation's land is committed whatever the rules say. Its person only chats with it and never commits, so
// left uncommitted the work would sit in the main tree, unseen by every later agent cut from HEAD, until someone who
// never asked for it committed it by hand. The rule's reason to leave lands uncommitted, the developer's review boundary,
// is not a home's: the home judged the work itself before it merged it. Only the land's own claim; the owner's own edits
// still wait for the rule (versionMainTree).
const commitsItsOwnLands = (entry: Pick<PersistedAgent, "identity"> | undefined): boolean => entry?.identity.home === true;

// The commit message a conversation's work in the main tree goes under, and who signs it: the message drafted for it, or
// its title with the Test-Note and Allow lines its last word declared. Trailed with the conversation like its branch
// commits, which is how `git log` on main says which conversation a commit came from; the trailer joins the
// Test-Note/Allow paragraph rather than following it, and passes the commit-msg check as an ordinary footer. The person who
// answers for the conversation is named as the owner's policy says (git/attribution/commit-attribution.ts): as its
// author, in a Co-authored-by line, or not.
export const conversationCommit = async (
    services: Services,
    id: string,
    paths: readonly string[],
    drafted?: PersistedAgent["landing"]["message"],
): Promise<{ readonly subject: string; readonly message: string; readonly signer: CommitSigner }> => {
    const entry = services.agents.entry(id);
    const title = entry === undefined ? undefined : sharedTitleOf(entry);
    // The title stands in only when it could head a commit itself; the prefix would hide a narrated one from the check.
    const written = drafted?.subject ?? (title === undefined || commitSubjectFlaw(title) === undefined ? `Agent: ${title ?? id}` : ``);
    const built = committableSubject(written, paths);
    // A replaced subject still carries the `!` its Breaking-Note trailer needs: release tooling majors on the marker.
    const subject = built !== written && drafted?.breaking !== undefined ? markSubjectBreaking(built) : built;
    if (subject !== written) {
        services.logger.warn({ agent: id, refused: written, subject }, "its subject could not head a commit, committed under one built from the change");
    }
    const said = drafted ?? (entry === undefined ? {} : await conversationTrailers(services, entry));
    const { trailers, signer } = await attributionFor(services, memberOfConversation(services, id));
    return { subject, message: withTrailers(withConversationTrailer(landedCommitMessage({ ...said, subject }), id), trailers), signer };
};

// One repo's claim: the paths this agent's landing put in its main tree that history has not absorbed yet.
interface RepoClaim {
    readonly repo: string;
    readonly dir: string;
    readonly paths: readonly string[];
}

// The claim is read off git (origins.ts), which is exactly the set a commit should carry.
const claimsOf = async (services: Pick<Services, "agentWorktrees" | "agentOrigins">, id: string, repos: readonly string[]): Promise<RepoClaim[]> => {
    const claims: RepoClaim[] = [];
    for (const repo of repos) {
        const dir = services.agentWorktrees.mainDir(repo);
        const origins = await services.agentOrigins.forRepo(repo, dir);
        const paths = claimedPaths(origins, id);
        if (paths.length > 0) {
            claims.push({ repo, dir, paths });
        }
    }
    return claims;
};

// What one landing's commit made: the subject it went under, and the commit each repo took.
interface ClaimCommitted {
    readonly subject: string;
    readonly commits: readonly { readonly repo: string; readonly sha: string }[];
}
const NOTHING_COMMITTED: ClaimCommitted = { subject: "", commits: [] };

// Commits one landing's claimed paths in each repo it spans, under the repo lock so a land or a discard queues behind
// it. Returns the commits it made. Every land reaches the main tree's history here (a turn's, one by hand, a
// conflict's re-land, a fix-up's), so this is where its subject is judged: whichever path drafted or stored it. With
// `drafted` false the draft was not waited for, so the record's message is not this land's and the title heads it.
const commitClaim = async (services: Services, id: string, drafted = true): Promise<ClaimCommitted> => {
    const entry = services.agents.entry(id);
    if (entry === undefined) {
        return NOTHING_COMMITTED;
    }
    const claims = await claimsOf(
        services,
        id,
        reposOf(entry).map((composed) => composed.repo),
    );
    if (claims.length === 0) {
        return NOTHING_COMMITTED;
    }
    const { subject, message, signer } = await conversationCommit(services, id, claims.flatMap((claim) => claim.paths), drafted ? entry.landing.message : undefined);
    const committed: { repo: string; sha: string }[] = [];
    for (const claim of claims) {
        const sha = await withRederivedRepo(claim.dir, (run) => services.agentWorktrees.withRepoLock(claim.repo, run), async () => {
            // Another land may have reached the tree while this commit queued. Read the claim under the same lock
            // as the commit, after that land's writers, rather than staging a file list captured before them.
            const [current] = await claimsOf(services, id, [claim.repo]);
            if (current === undefined || !(await commitOnly(current.dir, current.paths, message, signer))) {
                return undefined;
            }
            // Read under the same lock, so it is this commit and not one a later land made on top of it.
            return (await headSha(current.dir)) ?? "";
        });
        if (sha !== undefined) {
            committed.push({ repo: claim.repo, sha });
        }
    }
    return { subject, commits: committed };
};

// A home's land as committed, filed on its card under the land its transcript row names (AgentSummary.commits), so the
// chat can say what went into history and offer to take it back. Best-effort: the commit stands whatever this does.
const fileHomeCommit = async (services: Services, id: string, land: string | undefined, made: ClaimCommitted): Promise<void> => {
    const commits = made.commits.filter((commit) => commit.sha !== "");
    if (land === undefined || commits.length === 0 || !commitsItsOwnLands(services.agents.entry(id))) {
        return;
    }
    try {
        await services.agents.recordHomeCommit(id, { land, at: Date.now(), subject: made.subject, commits });
    } catch (error) {
        services.logger.warn({ err: error, agent: id }, "landed: the home's commit could not be filed on its card");
    }
};

// The land's version-pending mark (registry/land-marks.ts) answered: the settle that ran for it is over, however it
// ended. Only the mark this settle began under: a newer land's is its own settle's to clear. A write that fails leaves
// the mark, and the next boot settles that land once more, which finds nothing left to commit when this one made it.
const answerVersionMark = async (services: Pick<Services, "agents" | "logger">, id: string, since: number | undefined): Promise<void> => {
    if (since === undefined) {
        return;
    }
    try {
        await services.agents.amendLandMarks(id, (marks) => (marks.versionPending === since ? { ...marks, versionPending: undefined } : marks));
    } catch (error) {
        services.logger.warn({ err: error, agent: id }, "landed: its version-pending mark could not be cleared, the next boot settles it again");
    }
};

// The land's subject drafted, unless something comes to wait on its commit first (`hurried`): answers whether the draft
// finished. An ordinary draft failure is already told on its report and falls back to the title; an execution-domain
// refusal is not permission to continue. A draft outrun by a waiter keeps going and still writes the land's report and
// its subject on the record; only the commit no longer waits for it, and a commit already made is never rewritten.
const draftUnlessHurried = async (services: Services, id: string, hurried: Promise<void> | undefined): Promise<boolean> => {
    const draft = describeLanding(services, id).then(
        () => true,
        (error: unknown) => {
            // Said again where the draft said it itself; one that failed before it could would leave a queued commit waiting.
            services.events.publish("landing.described", { conversationId: id, outcome: "failed" });
            if (error instanceof AgentDomainRefusedError) { throw error; }
            services.logger.debug({ err: error, agent: id }, "landed subject: draft failed");
            return true;
        },
    );
    if (hurried === undefined) {
        return draft;
    }
    // The draft keeps running past a hurry; a refusal it meets then is only its own line, the commit having gone ahead.
    void draft.catch((error: unknown) => services.logger.warn({ err: error, agent: id }, "landed subject: draft refused after its commit went ahead"));
    return Promise.race([draft, hurried.then(() => false)]);
};

// What happens to a landing once it is in the tree: the subject is drafted first, then, with the rule standing or the
// land a home conversation's, the claim is committed under it. `unhold` is called the moment no commit is coming: at once
// when neither holds, otherwise once the claim is committed (or failed to be). The land's version-pending mark is cleared as it ends, so only
// a daemon that died meanwhile leaves it for the boot (settlePendingVersions).
//
// (2026-10-20) `hurried` settles when a land or a turn opening comes to wait on this commit (versionCommitsSettled). The
// draft is a model call (perf `landing.subject`: 15 s mean, 18 s max), and every later land into the repo and every
// isolated turn start used to wait it out. Hurried, the claim is committed at once under the title, as a failed draft's
// is, so the waiter still reads this work committed under its own conversation's trailer, but waits only for git.
// Nothing waiting, the draft is waited for as before and heads the commit.
export const settleLanding = async (
    services: Services,
    id: string,
    unhold: () => void = () => undefined,
    hurried?: Promise<void>,
    // The land's id, as its transcript row names it: where a home files the commit it made (fileHomeCommit).
    land?: string,
): Promise<void> => {
    const since = landMarksOf(services.agents.entry(id)).versionPending;
    try {
        const { rules } = await services.sandboxSettings.get();
        const rule = versionRuleOf(rules);
        const commits = rule !== undefined || commitsItsOwnLands(services.agents.entry(id));
        if (!commits) {
            unhold();
        }
        const drafted = await draftUnlessHurried(services, id, commits ? hurried : undefined);
        if (!commits) {
            return;
        }
        // The derived files are written after the land, in the background (rederive.ts): the commit waits for them, so
        // they ride the commit of the work they were derived from. Seconds, and usually over while the draft was written.
        const entry = services.agents.entry(id);
        await rederiveSettled(entry === undefined ? [] : reposOf(entry).map((composed) => services.agentWorktrees.mainDir(composed.repo)));
        const made = await commitClaim(services, id, drafted);
        const committed = made.commits.map((commit) => commit.repo);
        if (committed.length === 0) {
            services.logger.info({ agent: id }, "landed: nothing of it was left to commit");
            return;
        }
        await fileHomeCommit(services, id, land, made);
        // The commit itself moves HEAD, which the daemon's ref watcher already announces to every panel; only the firing
        // needs recording here.
        if (rule !== undefined) {
            services.ruleFirings.stamp(rule.id, Date.now()).catch((error: unknown) => services.logger.warn({ err: error }, "rule firing stamp failed"));
        }
        services.logger.info({ agent: id, repos: committed }, "landed: versioned");
        await pushLanded(services, rules, committed);
    } finally {
        await answerVersionMark(services, id, since);
        unhold();
    }
};

// Lands whose version commit is still to come, per main checkout, from the moment the land wrote the tree. Until that
// commit, the landed paths are uncommitted edits in the main tree like any of the owner's, so a second land judged in
// that window would read another agent's work as the owner's and be refused on it: a card asking the owner to commit
// edits the version commit takes a moment later, and a rebase that never saw the work it has to merge with.
// Each is the settle's end and the hurry that tells it someone is waiting (settleLanding).
interface Versioning {
    readonly settled: Promise<void>;
    readonly hurry: () => void;
}
const versioning = new Map<string, Set<Versioning>>();

// One land's own end of its hold: what tells its settle to hurry, and what lets the checkouts go.
interface Owed {
    readonly hurried: Promise<void>;
    readonly unhold: () => void;
}

// A land that wrote the main tree and whose settle has not begun, by conversation (versionOwed).
const written = new Map<string, Owed>();

// Longest a land waits on another's version commit. A waiter hurries the commit past its draft, so this is only the
// fallback for a commit that itself hangs (a repo lock held long, a git that stalls): past it the land judges the tree as
// it stands, as it always did.
const VERSION_WAIT_MS = 60_000;

// Holds each named main checkout until the settle ends.
const holdVersioning = (dirs: readonly string[], held: Versioning): void => {
    for (const dir of dirs) {
        const holds = versioning.get(dir) ?? new Set<Versioning>();
        holds.add(held);
        versioning.set(dir, holds);
    }
    void held.settled.finally(() => {
        for (const dir of dirs) {
            const holds = versioning.get(dir);
            holds?.delete(held);
            if (holds?.size === 0) {
                versioning.delete(dir);
            }
        }
    });
};

// Resolves once no land into these repos is waiting on its version commit, or after `capMs`; never rejects. Awaited
// before a land's pre-land rebase, so the branch is rebased onto the commit and the land judged against it, and before
// an isolated turn commits the owner's remainder. Hurries each commit it waits on, so it waits for git, not the draft.
export const versionCommitsSettled = async (
    services: Pick<Services, "agentWorktrees">,
    repos: readonly string[],
    capMs: number = VERSION_WAIT_MS,
): Promise<void> => {
    if (versioning.size === 0) {
        return;
    }
    const pending = repos.flatMap((repo) => [...(versioning.get(services.agentWorktrees.mainDir(repo)) ?? [])]);
    if (pending.length === 0) {
        return;
    }
    for (const held of pending) {
        held.hurry();
    }
    const cap = new AbortController();
    await Promise.race([Promise.allSettled(pending.map((held) => held.settled)), sleep(capMs, { signal: cap.signal, unref: true })]);
    cap.abort();
};

// Settles once every land into these repos still owed its version commit has made it, hurrying none, so each keeps the
// subject drafted for it; undefined when none is owed. For a save that can wait its turn (saves/quiet-save.ts).
export const versionSettling = (services: Pick<Services, "agentWorktrees">, repos: readonly string[]): Promise<void> | undefined => {
    const pending = repos.flatMap((repo) => [...(versioning.get(services.agentWorktrees.mainDir(repo)) ?? [])]);
    return pending.length === 0 ? undefined : Promise.allSettled(pending.map((held) => held.settled)).then(() => undefined);
};

const holdOwed = (services: Pick<Services, "agentWorktrees">, repos: readonly string[]): Owed => {
    const { promise: settled, resolve: unhold } = Promise.withResolvers<void>();
    const { promise: hurried, resolve: hurry } = Promise.withResolvers<void>();
    holdVersioning(
        repos.map((repo) => services.agentWorktrees.mainDir(repo)),
        { settled, hurry: () => hurry() },
    );
    return { hurried, unhold };
};

export interface VersionOwed {
    // The land wrote the main tree: its version commit is owed from here on. Called under the locks it wrote under.
    readonly wrote: () => void;
    // The land's door is done with it: a hold no settle took over (the land's record failed) lets go.
    readonly release: () => void;
}

/**
 * The version commit a land into the main tree owes, held from the write itself rather than from the settle that makes
 * it (settleLandingInBackground, which takes the hold over). The settle starts once the land is recorded and its card
 * read again: on 2026-12-29 that was 1.3 s after the write, in which a second conversation's land took the lock, found
 * the file, was told no commit was coming, and was refused on it as the owner's own edits.
 */
export const versionOwed = (services: Pick<Services, "agentWorktrees">, id: string, repos: readonly string[]): VersionOwed => {
    let held: Owed | undefined;
    return {
        wrote: () => {
            if (!written.has(id)) {
                held = holdOwed(services, repos);
                written.set(id, held);
            }
        },
        release: () => {
            if (held !== undefined && written.get(id) === held) {
                written.delete(id);
                held.unhold();
            }
        },
    };
};

// Never throws and never awaited on a land's own response: a land that already succeeded must not fail on its
// bookkeeping. Holds the repos it landed in synchronously, before anything else can land into them, or takes over the
// hold its write began (versionOwed).
export const settleLandingInBackground = (services: Services, id: string, land?: string): void => {
    const entry = services.agents.entry(id);
    const { hurried, unhold } = written.get(id) ?? holdOwed(services, entry === undefined ? [] : reposOf(entry).map((composed) => composed.repo));
    written.delete(id);
    // Before anything is awaited, so a commit queued on this land never reads the moment before the asking as "none".
    services.events.publish("landing.describing", { conversationId: id });
    void settleQuietly(services, id, unhold, hurried, land);
};

const settleQuietly = async (services: Services, id: string, unhold: () => void, hurried: Promise<void>, land: string | undefined): Promise<void> => {
    try {
        await settleLanding(services, id, unhold, hurried, land);
    } catch (error) {
        // Possibly before any draft was asked for, which is the end a commit queued on its message has to hear.
        services.events.publish("landing.described", { conversationId: id, outcome: "failed" });
        services.logger.warn({ err: error, agent: id }, "landed: settling failed");
    }
};

// THE VERSION COMMITS A RESTART CUT. A land's version commit runs off the land's own clock (the subject is drafted by a
// model first), so a daemon that died between the land and that commit left the landed paths uncommitted in the main
// tree, and the next isolated turn took them into the owner's remainder with no conversation trailer.
// Every land into the main tree marks its record as owing the commit (registry/land-marks.ts); the boot settles each
// marked one again, holding its repos from that moment as a fresh land does, so a land or a turn opening there waits for
// its commit (versionCommitsSettled), and the remainder leaves its paths alone until then (versionMainTree). A boot step
// (bootstrap/boot-chain.ts), so it holds before the gate opens and before anything can start or resume a turn. Answers the
// conversations it settles.
export const settlePendingVersions = (services: Services): string[] => {
    const owed = services.agents.ids().filter((id) => landMarksOf(services.agents.entry(id)).versionPending !== undefined);
    for (const id of owed) {
        settleLandingInBackground(services, id);
    }
    if (owed.length > 0) {
        services.logger.info({ agents: owed }, "landed: version commits a restart cut are being made now");
    }
    return owed;
};

// Each repo's paths that lands still owing their version commit claim: left out of the remainder, or it would take
// another conversation's work under the owner's subject and lose the trailer that names it.
export const pendingClaims = async (services: Pick<Services, "agents" | "agentWorktrees" | "agentOrigins">, repos: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> => {
    const left = new Map<string, string[]>();
    for (const id of services.agents.ids()) {
        const entry = services.agents.entry(id);
        if (entry === undefined || landMarksOf(entry).versionPending === undefined) {
            continue;
        }
        const spanned = reposOf(entry).flatMap(({ repo }) => (repos.includes(repo) ? [repo] : []));
        for (const claim of await claimsOf(services, id, spanned)) {
            left.set(claim.repo, [...(left.get(claim.repo) ?? []), ...claim.paths]);
        }
    }
    return left;
};

// A project folder's remainder: what file sync delivered since the last boundary, and any land not committed since.
const folderMessage = (repo: string): string => withOwnEditsTrailer(`Your ${repo} folder as it stands`);

// The owner's own remainder in one repo's main tree, committed under what it holds; the caller holds the repo's lock.
// `left` stays out of it. Answers whether there was anything to commit.
export const commitOwnRemainder = (services: Pick<Services, "agentWorktrees">, repo: string, folder: boolean, left: readonly string[]): Promise<boolean> => {
    const dir = services.agentWorktrees.mainDir(repo);
    const root = services.agentWorktrees.mainDir("root");
    return commitWorktreeRemainder(repo, dir, folder ? folderMessage(repo) : () => ownEditsMessage(repo, dir, root, left), root, undefined, left);
};

type VersionDeps = Pick<Services, "agentWorktrees" | "logger">;

// Each repo's main-tree remainder committed under the repo's lock; answers the repos that took a commit. Best-effort per
// repo: one that refuses stays as it was and is said in the log.
const commitRemainders = async (
    services: VersionDeps,
    repos: readonly string[],
    folders: readonly string[],
    left: ReadonlyMap<string, readonly string[]> = new Map(),
): Promise<string[]> => {
    const committed: string[] = [];
    for (const repo of repos) {
        try {
            const did = await services.agentWorktrees.withRepoLock(repo, () => commitOwnRemainder(services, repo, folders.includes(repo), left.get(repo) ?? []));
            if (did) {
                committed.push(repo);
            }
        } catch (error) {
            services.logger.warn({ err: error, repo }, "version: committing the main tree's remainder failed");
        }
    }
    return committed;
};

// Which of these repos are project folders' mirrors (git/remote/project-repo.ts). A repo that cannot be asked is left
// out, as one the version rule does not reach is.
export const projectFolders = async (services: VersionDeps, repos: readonly string[]): Promise<string[]> => {
    const marked = await Promise.all(
        repos.map(async (repo) => {
            try {
                return (await isProjectFolderRepo(services.agentWorktrees.mainDir(repo))) ? [repo] : [];
            } catch (error) {
                services.logger.warn({ err: error, repo }, "version: could not tell whether a repo is a project folder");
                return [];
            }
        }),
    );
    return marked.flat();
};

// A PROJECT FOLDER IS VERSIONED WHATEVER THE RULE SAYS. Its repo is a mirror of a folder file sync fills, never anyone's
// review boundary: nothing committed there reaches the owner (the git bridge refuses a project pairing), and their own
// edits arrive in it uncommitted by construction. Left uncommitted, a checkout cut from its HEAD reads the folder as it
// was at the first boot, and every land is judged against edits that read as the owner's work in progress, so it is
// refused on any file both touched. Committed at each boundary instead, a land is judged against what the folder holds,
// and a file both touched is a merge rather than a wall.
export const versionProjectFolders = async (services: VersionDeps, repos: readonly string[]): Promise<string[]> => {
    const folders = await projectFolders(services, repos);
    return commitRemainders(services, folders, folders);
};

// Commits whatever is dirty in the main tree of each repo a turn is about to span, when the version rule stands;
// otherwise only the project folders' (above), since an uncommitted tree is the developer's review boundary.
// Best-effort: a repo that refuses stays as it was and the turn goes on without the owner's latest edits, which is
// what happened before this existed. A land's version commit still to come is waited for first, as a land waits for it,
// so the turn reads that work as its own commit; one that outlasts the wait keeps its paths out of the remainder.
export const versionMainTree = async (services: Services, repos: readonly string[]): Promise<string[]> => {
    await versionCommitsSettled(services, repos);
    const { rules } = await services.sandboxSettings.get();
    const folders = await projectFolders(services, repos);
    const left = await pendingClaims(services, repos);
    if (versionRuleOf(rules) === undefined) {
        return commitRemainders(services, folders, folders, left);
    }
    return commitRemainders(services, repos, folders, left);
};
