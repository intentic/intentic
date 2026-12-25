import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Services } from "../../composition.js";
import { conversationTrailer, withTrailers } from "../../git-identity.js";
import { attributionFor } from "./commit-attribution.js";

// A commit the Changes panel makes: signed for the person who pressed it, as the owner's policy names people, and
// trailed with every conversation whose landed work the index carries. Until 2026-11-04 a panel commit named nobody,
// and landed work committed from the panel lost the Conversation-Id its land would have written: 0 of the last 300
// commits on intentic's main carried one.

// What the index holds against HEAD, as paths; a rename reads as its two sides, so either one finds its origin.
const stagedPaths = async (dir: string, git: GitRunner): Promise<string[]> => {
    const { stdout } = await git(dir, ["diff", "--cached", "--name-only", "-z", "--no-renames"]);
    return stdout.split("\0").filter((path) => path !== "");
};

// The panel's commit: whatever is staged, under its signer and trailers; false when the index held nothing.
// `hooks` says whether the repository's own hooks run, as they would for the person at a terminal: the caller answers
// "skip" wherever a jailed turn could have written them (index.routes.ts), since a hook is a program in the repository
// and the daemon runs it as root (@intentic/base/git GIT_HOOKS_OFF).
export const commitAsPanel = async (
    services: Pick<Services, "config" | "sandboxSettings" | "agentOrigins" | "git">,
    commit: { readonly repo: string; readonly dir: string; readonly message: string; readonly member: string | undefined },
    hooks: "run" | "skip",
    git: GitRunner = defaultGit,
): Promise<boolean> => {
    // Provenance a failed read cannot give is left off; the person's commit still goes in.
    const [attribution, staged, origins] = await Promise.all([
        attributionFor(services, commit.member),
        stagedPaths(commit.dir, git).catch((): string[] => []),
        services.agentOrigins.forRepo(commit.repo, commit.dir).catch((): Readonly<Record<string, readonly string[]>> => ({})),
    ]);
    // The conversations whose landed work the commit takes, newest land first, each once.
    const conversations = [...new Set(staged.flatMap((path) => origins[path] ?? []))];
    const message = withTrailers(commit.message, [...conversations.map(conversationTrailer), ...attribution.trailers]);
    return services.git.commitIndex(commit.dir, message, attribution.signer, git, hooks);
};
