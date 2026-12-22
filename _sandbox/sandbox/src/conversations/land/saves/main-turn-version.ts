import { landedCommitMessage } from "@intentic/sandbox-contract/state/landed-commit";
import type { Services } from "../../../composition.js";
import { commitOnly } from "../../../git/changes/changes-index.js";
import { scratchOf, scratchScopeOf } from "../../../git/changes/scratch.js";
import { committableSubject, commitSubjectFlaw } from "../../../git/ops/commit-message.js";
import { operationInProgress } from "../../../git/ops/operation.js";
import { attributionFor, memberOfConversation } from "../../../git/attribution/commit-attribution.js";
import { type CommitSigner, withConversationTrailer, withTrailers } from "../../../git-identity.js";
import { opt } from "../../../opt.js";
import { currentRepos } from "../../../workspace/watch/repo-watch.js";
import { sharedTitleOf } from "../../seal/seal-family.js";
import { conversationTrailers } from "../message/landed-subject.js";
import { committableDirt, dirtyFiles, signDirt, signedDirt } from "./main-tree-dirt.js";
import { quietSaveRefusal } from "./quiet-save.js";
import { fallbackSubject, pendingClaims, versionRuleOf } from "../version-landed.js";

// A MAIN-TREE CONVERSATION'S WORK, COMMITTED AT ITS TURN'S END. A conversation without a checkout of its own writes
// straight into the main tree and never lands, so nothing committed its work: it waited for the owner's next save and went
// into history as "Your edits", with no word of the conversation it came from. In a hands-off sandbox (and while its
// version rule stands, as for the quiet save) each such turn now commits what it changed as it ends, whether it finished,
// failed or was stopped, since nothing else will: under the conversation's title, with its trailer and the person who
// answers for it named as the owner's policy says, the way a land's commit is made (version-landed.ts commitClaim).
//
// What the turn changed is read off git, not its tool calls (a shell writes too): each repo's dirty files as the turn
// opens, signed by size and time, against the same as it closes. A file dirty at the close that was clean at the open,
// or changed since, is the turn's. An edit the owner made in the same minutes reads as the turn's too; nothing tells
// them apart, and either way it is committed. The rest (a file the turn left as it found it) stays for the quiet save.

export interface MainTurnVersion {
    // Starts reading the tree as the turn opens, answering once the reading is in; the turn does not wait for it.
    readonly open: () => Promise<void>;
    // Commits what the turn changed, once its body is over. Never throws.
    readonly close: () => Promise<void>;
}

type TreeReading = ReadonlyMap<string, ReadonlyMap<string, string>>;

// Each repo of the main tree with its dirty files signed; a repo git cannot read is left out.
const readTree = async (services: Services): Promise<TreeReading> => {
    const repos = ["root", ...(await currentRepos(services.workspace.root))];
    const read = await Promise.all(
        repos.map(async (repo) => {
            // allow(silent-catch): a repo git cannot read (half-cloned, mid-removal) has no turn's work to commit.
            const signed = await signedDirt(services.agentWorktrees.mainDir(repo)).catch(() => undefined);
            return signed === undefined ? [] : [[repo, signed] as const];
        }),
    );
    return new Map(read.flat());
};

// The message the turn's work goes under in one repo: the conversation's title, made committable as a land's is, with
// its Test-Note and Allow lines, its trailer and its person.
const messageOf = async (services: Services, id: string, paths: readonly string[]): Promise<{ message: string; signer: CommitSigner }> => {
    const entry = services.agents.entry(id);
    const title = entry === undefined ? undefined : sharedTitleOf(entry);
    const written = title === undefined || commitSubjectFlaw(title) === undefined ? fallbackSubject(title, id) : ``;
    const trailers = entry === undefined ? {} : await conversationTrailers(services, entry);
    const attribution = await attributionFor(services, memberOfConversation(services, id));
    const message = withTrailers(
        withConversationTrailer(
            landedCommitMessage({
                subject: committableSubject(written, paths),
                ...opt("testNote", trailers.testNote),
                ...opt("allows", trailers.allows === undefined ? undefined : [...trailers.allows]),
            }),
            id,
        ),
        attribution.trailers,
    );
    return { message, signer: attribution.signer };
};

// One repo's share of the turn, committed under the repo's lock: what changed since the opening reading, but scratch,
// a nested checkout, and the paths a land still owes its own commit. Skipped in a repo halted in a merge, rebase or pick.
const commitRepo = async (services: Services, id: string, repo: string, before: ReadonlyMap<string, string>): Promise<boolean> => {
    const dir = services.agentWorktrees.mainDir(repo);
    return services.agentWorktrees.withRepoLock(repo, async () => {
        const operation = await operationInProgress(dir);
        if (operation !== undefined) {
            services.logger.info({ agent: id, repo, operation }, "main-tree turn: its repo is halted mid-operation, its work waits for the quiet save");
            return false;
        }
        const files = await dirtyFiles(dir);
        const now = await signDirt(dir, files);
        const changed = new Set([...now].filter(([path, signed]) => before.get(path) !== signed).map(([path]) => path));
        if (changed.size === 0) {
            return false;
        }
        const leave = (await pendingClaims(services, [repo])).get(repo) ?? [];
        const scratch = await scratchOf(dir, await scratchScopeOf(repo, services.agentWorktrees.mainDir("root"), dir));
        const paths = committableDirt(files, scratch, leave)
            .map((file) => file.path)
            .filter((path) => changed.has(path));
        if (paths.length === 0) {
            return false;
        }
        const { message, signer } = await messageOf(services, id, paths);
        return commitOnly(dir, paths, message, signer);
    });
};

export const mainTurnVersion = (services: Services, id: string): MainTurnVersion => {
    let opened: Promise<TreeReading | undefined> = Promise.resolve(undefined);
    return {
        open: async () => {
            opened = (async () => (quietSaveRefusal(await services.sandboxSettings.get()) === undefined ? readTree(services) : undefined))().catch(
                (error: Error) => {
                    services.logger.warn({ err: error, agent: id }, "main-tree turn: reading the tree as it opened failed, its work waits for the quiet save");
                    return undefined;
                },
            );
            await opened;
        },
        close: async () => {
            try {
                const before = await opened;
                if (before === undefined) {
                    return;
                }
                // Read again: a sandbox switched to hands-on while the turn ran leaves its work to the owner.
                const { rules, mode } = await services.sandboxSettings.get();
                const rule = versionRuleOf(rules);
                if (quietSaveRefusal({ rules, mode }) !== undefined || rule === undefined) {
                    return;
                }
                const committed: string[] = [];
                for (const [repo, signed] of before) {
                    // One repo that refuses (a commit hook, a lock) leaves the others' commits to be made.
                    const made = await commitRepo(services, id, repo, signed).catch((error: Error) => {
                        services.logger.warn({ err: error, agent: id, repo }, "main-tree turn: committing its work failed, it waits for the quiet save");
                        return false;
                    });
                    if (made) {
                        committed.push(repo);
                    }
                }
                if (committed.length > 0) {
                    services.logger.info({ agent: id, repos: committed }, "main-tree turn: its work versioned");
                    services.ruleFirings.stamp(rule.id, Date.now()).catch((error: Error) => services.logger.warn({ err: error }, "rule firing stamp failed"));
                }
            } catch (error) {
                services.logger.warn({ err: error, agent: id }, "main-tree turn: committing its work failed, it waits for the quiet save");
            }
        },
    };
};
