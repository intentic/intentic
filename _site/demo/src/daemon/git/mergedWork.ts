import { MERGED_WORK_PAGE, type MergedCommit, type MergedSession, type MergedWork } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { PAST_SESSIONS } from "../../fixture/git/gitSeeds";
import { REPOS } from "../../fixture/workspace";
import { roster } from "../board/roster";
import { AGENT_AUTHOR, type Commit, graphOf, reachable, type Repo, tipOf } from "./gitGraph";
import { changeOf } from "./gitReads";

// GET /git/merged: what reached every repo's checked-out line, newest first, each commit with what its own message says of
// it, as the daemon reads the trailers it signed (its git/review/merged-work.ts).

const trailersOf = (body: string, key: string): string[] => [...body.matchAll(new RegExp(`^${key}: (.+)$`, `gmu`))].flatMap(([, value]) => value ?? []);

const sessionOf = (id: string): MergedSession => {
    const title = roster.agents.find((agent) => agent.id === id)?.title ?? PAST_SESSIONS[id];
    return title === undefined ? { id } : { id, title };
};

const mergedCommit = (repo: Repo, commit: Commit): MergedCommit => {
    const files = commit.files.map(changeOf);
    const [note] = trailersOf(commit.body, `Release-Note`);
    const reverts = /^This reverts commit ([0-9a-f]{40})/mu.exec(commit.body)?.[1];
    const tags = [...repo.tags].filter(([, sha]) => sha === commit.sha).map(([name]) => name);
    return {
        repo: repo.id,
        sha: commit.sha,
        at: commit.at,
        subject: commit.subject,
        ...(note === undefined ? {} : { note }),
        ...(commit.email === AGENT_AUTHOR.email ? {} : { author: commit.author }),
        ...(trailersOf(commit.body, `Edits-By`).length === 0 ? {} : { own: true }),
        sessions: trailersOf(commit.body, `Conversation-Id`).map(sessionOf),
        files: files.length,
        additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
        deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
        ...(tags.length === 0 ? {} : { tags }),
        ...(reverts === undefined ? {} : { reverts }),
    };
};

export const mergedWork = (limit = MERGED_WORK_PAGE): MergedWork => {
    const commits = [`root`, ...REPOS]
        .flatMap((id) => {
            const repo = graphOf(id);
            return [...reachable(repo, [tipOf(repo)])].flatMap((sha) => {
                const commit = repo.commits.get(sha);
                return commit === undefined || commit.parents.length > 1 ? [] : [mergedCommit(repo, commit)];
            });
        })
        .toSorted((one, other) => other.at - one.at);
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
};
