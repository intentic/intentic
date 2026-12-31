import { execFile } from "node:child_process";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { type Check, CHECKS_FILE, ChecksFileSchema, type LastCommit } from "./checks.js";

/* THE CHECKS THE WORKSPACE DECLARES: every repository's `.intentic/operations.json` at HEAD. Read again when a repository's
   refs move; a repository git could not answer for keeps what it last declared, so a slow disk closes no problem. */

// git without a pager or a prompt, so a read never waits on a terminal nobody is at.
const QUIET_ENV = { ...process.env, GIT_TERMINAL_PROMPT: `0`, GIT_PAGER: `cat`, LC_ALL: `C` };
const GIT_TIMEOUT_MS = 20_000;

type GitAnswer = { readonly out: string } | { readonly refused: true } | { readonly failed: string };

// `refused`: git ran and said no (no such file at HEAD, no commit yet). `failed`: it was not there to ask.
const git = (dir: string, args: readonly string[]): Promise<GitAnswer> =>
    new Promise((resolve) => {
        execFile(`git`, [...args], { cwd: dir, env: QUIET_ENV, maxBuffer: 4 * 1024 * 1024, timeout: GIT_TIMEOUT_MS }, (error, stdout) => {
            resolve(error === null ? { out: stdout } : Number.isInteger(error.code) && error.killed !== true ? { refused: true } : { failed: errorMessage(error) });
        });
    });

export interface Declaration {
    readonly repo: string;
    readonly checks: readonly Check[];
    // Why its file cannot be used, when there is one that cannot.
    readonly broken?: string | undefined;
}

const declarationOf = (repo: string, text: string): Declaration => {
    try {
        const parsed = ChecksFileSchema.safeParse(JSON.parse(text));
        const why = (path: readonly PropertyKey[], message: string): string => (path.length === 0 ? message : `${path.join(`.`)}: ${message}`);
        return parsed.success ? { repo, checks: parsed.data.checks } : { repo, checks: [], broken: parsed.error.issues.map(({ path, message }) => why(path, message)).join(`\n`) };
    } catch (error) {
        return { repo, checks: [], broken: errorMessage(error) };
    }
};

export interface Declarations {
    readonly read: () => Promise<readonly Declaration[]>;
    readonly moved: () => void;
    readonly lastCommit: LastCommit;
}

export const declarationsOf = (workspaceRoot: string, repos: () => Promise<readonly string[]>, log: (message: string) => void): Declarations => {
    const dirOf = (repo: string): string => (repo === `root` ? workspaceRoot : join(workspaceRoot, repo));
    let known: ReadonlyMap<string, Declaration> = new Map();
    let stale = true;
    const declaredIn = async (repo: string): Promise<Declaration | undefined> => {
        const answer = await git(dirOf(repo), [`show`, `HEAD:${CHECKS_FILE}`]);
        if (`failed` in answer) {
            log(`could not read the checks of ${repo}: ${answer.failed}`);
            stale = true;
            return known.get(repo);
        }
        return `out` in answer ? declarationOf(repo, answer.out) : undefined;
    };
    return {
        read: async () => {
            if (stale) {
                stale = false;
                const declared = await Promise.all((await repos()).map(declaredIn)).catch((error: Error) => {
                    stale = true;
                    throw error;
                });
                known = new Map(declared.filter((each) => each !== undefined).map((each) => [each.repo, each]));
            }
            return [...known.values()];
        },
        moved: () => {
            stale = true;
        },
        lastCommit: async (repo, paths, before) => {
            const answer = await git(repo === undefined ? workspaceRoot : dirOf(repo), [`log`, `-1`, `--format=%ct`, `--before=${Math.floor(before / 1000)}`, `HEAD`, `--`, ...paths]);
            const seconds = `out` in answer ? Number(answer.out.trim()) : 0;
            return seconds > 0 ? seconds * 1000 : undefined;
        },
    };
};
