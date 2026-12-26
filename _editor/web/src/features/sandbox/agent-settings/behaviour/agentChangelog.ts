import { basename } from "@intentic/ui/path";

// How the changelog row's closed value names the repositories that are on: by name while they fit, so the usual answer
// (one or two of a dozen) is read without opening anything, and the rest as a count.

/** How many names the value has room for. */
const NAMED = 2;

export interface NamedRepositories {
    readonly names: string;
    /** How many more are on. */
    readonly more: number;
}

/** `on` by name, out of `all`: a folder's own name alone, or its whole path where another repository shares it. */
export const namedRepositories = (on: readonly string[], all: readonly string[], workspace: string): NamedRepositories => {
    const nameOf = (repo: string): string => {
        if (repo === `root`) {
            return workspace;
        }
        const own = basename(repo);
        return all.some((other) => other !== repo && basename(other) === own) ? repo : own;
    };
    return { names: on.slice(0, NAMED).map(nameOf).join(`, `), more: Math.max(0, on.length - NAMED) };
};
