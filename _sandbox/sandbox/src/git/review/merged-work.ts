import { defaultGit, type GitRunner } from "@intentic/base/git";
import { errorMessage } from "@intentic/base/errors";
import { MERGED_WORK_PAGE, type MergedCommit, type MergedSession, type MergedWork } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { isGeneratedPath } from "@intentic/sandbox-contract/text/path-refs";
import type { Logger } from "pino";
import { AGENT_GIT_AUTHOR, CONVERSATION_TRAILER, OWN_EDITS_TRAILER } from "../../git-identity.js";
import { opt } from "../../opt.js";
import { mapBounded } from "./scan-repos.js";

// WHAT REACHED THE MAIN LINE LATELY, across every repository: the History panel's timeline. Each commit is read for what it
// says of itself (its Release-Note, the sessions it was made for) and how big it is. Read off the checked-out line
// alone, unlike the graph's log, which is every ref: work still on a branch is not merged.

const RS = "\x1e";
const US = "\x1f";
const LIST = "\x1d";

const trailer = (key: string): string => `%(trailers:key=${key},valueonly,unfold,separator=%x1d)`;
const FORMAT = [`${RS}%H`, "%at", "%an", "%ae", "%D", trailer(CONVERSATION_TRAILER), trailer("Release-Note"), trailer("Breaking-Note"), trailer(OWN_EDITS_TRAILER), "%s", "%b"].join(US);

// A program of the forge's signs with this in its name or its address ("dependabot[bot]"); an agent never does.
const BOT = "[bot]";
const TAG = "tag: ";
const REVERTS = /^This reverts commit ([0-9a-f]{40,64})/mu;

type Unsized = Omit<MergedCommit, "files" | "additions" | "deletions" | "sessions"> & { readonly conversations: readonly string[] };

const listOf = (value: string | undefined): string[] => (value ?? "").split(LIST).map((each) => each.trim()).filter((each) => each !== "");

const parse = (repo: string, record: string): Unsized | undefined => {
    const [sha, at, author = "", email = "", decorations = "", conversations, notes, breaking, own, subject = "", ...body] = record.split(US);
    if (sha === undefined || sha === "") {
        return undefined;
    }
    const tags = decorations.split(", ").filter((ref) => ref.startsWith(TAG)).map((ref) => ref.slice(TAG.length));
    return {
        repo,
        sha,
        at: Number(at) * 1000,
        subject,
        conversations: [...new Set(listOf(conversations))],
        ...opt("author", email === AGENT_GIT_AUTHOR.email ? undefined : author),
        ...opt("note", listOf(notes)[0]),
        ...opt("breaking", listOf(breaking)[0]),
        ...opt("bot", author.includes(BOT) || email.includes(BOT) ? true : undefined),
        ...opt("own", listOf(own).length > 0 ? true : undefined),
        ...opt("tags", tags.length === 0 ? undefined : tags),
        ...opt("reverts", REVERTS.exec(body.join(US))?.[1]),
    };
};

// One commit past the limit is asked for, so "there is older work" is read rather than guessed.
const readLine = async (repo: string, dir: string, limit: number, git: GitRunner): Promise<Unsized[]> => {
    const { stdout } = await git(dir, [
        "log", "--no-merges", "--decorate=short", "--decorate-refs=refs/tags/", `--max-count=${limit + 1}`, `--format=${FORMAT}`, "HEAD", "--",
    ]);
    return stdout.split(RS).flatMap((record) => (record === "" ? [] : (parse(repo, record) ?? [])));
};

interface CommitSize {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
}
const NOTHING: CommitSize = { files: 0, additions: 0, deletions: 0 };

// Counting a commit's lines diffs all of it (2026-12-24: 2.5 s for this repository's last hundred, most of that in two of
// them), and a commit never changes, so each is counted once and kept.
const SIZES_KEPT = 5000;
const SIZED_AT_ONCE = 20;
const SIZING = 4;

const NUMSTAT = /^(\d+|-)\t(\d+|-)\t(.+)$/u;

const countSizes = async (dir: string, shas: readonly string[], git: GitRunner): Promise<ReadonlyMap<string, CommitSize>> => {
    const { stdout } = await git(dir, ["log", "--no-walk=unsorted", "--numstat", `--format=${RS}%H`, ...shas, "--"]);
    return new Map(
        stdout.split(RS).flatMap((record) => {
            const [sha = "", ...lines] = record.split("\n");
            if (sha === "") {
                return [];
            }
            const size = { ...NOTHING };
            for (const line of lines) {
                const [, added, removed, path] = NUMSTAT.exec(line) ?? [];
                if (path === undefined) {
                    continue;
                }
                size.files += 1;
                // Git writes "-" for a binary file, which has no lines to count.
                if (!isGeneratedPath(path)) {
                    size.additions += added === "-" ? 0 : Number(added);
                    size.deletions += removed === "-" ? 0 : Number(removed);
                }
            }
            return [[sha, size] as const];
        }),
    );
};

const chunked = <T>(items: readonly T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

export interface MergedWorkRead {
    readonly repos: readonly { readonly repo: string; readonly dir: string }[];
    readonly limit?: number | undefined;
    /** The session a conversation id names, as this reader may know it; undefined for one they may not. */
    readonly sessionOf: (id: string) => MergedSession | undefined;
}

export const createMergedWork = (logger: Pick<Logger, "warn">, git: GitRunner = defaultGit) => {
    const sizes = new Map<string, CommitSize>();

    const sizeAll = async (commits: readonly Unsized[], dirOf: ReadonlyMap<string, string>): Promise<void> => {
        const uncounted = Map.groupBy(commits.filter((commit) => !sizes.has(commit.sha)), (commit) => commit.repo);
        const chunks = [...uncounted].flatMap(([repo, of]) => chunked(of.map((commit) => commit.sha), SIZED_AT_ONCE).map((shas) => ({ dir: dirOf.get(repo) ?? "", shas })));
        await mapBounded(chunks, SIZING, async ({ dir, shas }) => {
            for (const [sha, size] of await countSizes(dir, shas, git)) {
                sizes.set(sha, size);
            }
        });
        for (const sha of sizes.keys()) {
            if (sizes.size <= SIZES_KEPT) {
                break;
            }
            sizes.delete(sha);
        }
    };

    return async ({ repos, limit = MERGED_WORK_PAGE, sessionOf }: MergedWorkRead): Promise<MergedWork> => {
        const lines = await mapBounded(repos, SIZING, ({ repo, dir }) =>
            readLine(repo, dir, limit, git).catch((error: unknown): Unsized[] => {
                // A repository with nothing committed yet, or one git cannot read: the others' work still shows.
                logger.warn({ repo, err: errorMessage(error) }, "merged work: a repository's history was not read");
                return [];
            }),
        );
        const merged = lines.flat().toSorted((a, b) => b.at - a.at);
        const shown = merged.slice(0, limit);
        await sizeAll(shown, new Map(repos.map(({ repo, dir }) => [repo, dir])));
        return {
            commits: shown.map(({ conversations, ...commit }) => ({
                ...commit,
                ...(sizes.get(commit.sha) ?? NOTHING),
                sessions: conversations.flatMap((id) => sessionOf(id) ?? []),
            })),
            hasMore: merged.length > limit,
        };
    };
};
