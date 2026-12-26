import { host } from "./host";
import type { RepoState } from "./wire";

/* GITHUB'S DEPENDENCY ALERTS, WHERE THEY ARE OFF: one question about every such repository at once, on the board and in
   the Inbox, until somebody switches them on or leaves them off for good. A repository nobody scans shows no alert, which
   reads exactly like one with nothing wrong. Code scanning is not asked about: it runs on the owner's GitHub Actions
   minutes, and on a private repository needs a paid licence. */

/** Whether the reader may write on the forge from here: the maintainer floor, as the backend holds it. */
export const mayWrite = (): boolean => [`owner`, `maintainer`].includes(host().sandbox.tier());

/** The repositories the question is about, for a reader who can answer it. */
export const unwatched = (repos: readonly RepoState[]): readonly RepoState[] => {
    const off = repos.filter((repo) => repo.off?.includes(`dependabot`) === true);
    return off.length > 0 && mayWrite() ? off : [];
};
