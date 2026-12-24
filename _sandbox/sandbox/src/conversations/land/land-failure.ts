import { errorMessage } from "@intentic/base/errors";
import { isGitCorruption } from "@intentic/base/git";
import type { LandFailure } from "@intentic/sandbox-contract/schemas/agent-land";
import { UnlinkedCheckoutError } from "../worktrees/checkout-link.js";
import { OffMainLineError } from "../../git/main-line-lock.js";
import { opt } from "../../opt.js";

// The longest a broken land's words run on the card's record; git's own message can carry a whole command line.
const FAILURE_MAX_CHARS = 1_000;

// A land that threw rather than refused, as the card keeps it (AgentSummary.landFailure): its words, and which kind of
// failure it was (`unlinked` when the checkout lost its link to the workspace, `off_main_line` when the shared checkout was
// moved off its main line), the kinds the board says in its own words.
export const landFailureOf = (cause: unknown): { readonly reason: string; readonly code?: string } => {
    const said = errorMessage(cause);
    const reason = said.length > FAILURE_MAX_CHARS ? `${said.slice(0, FAILURE_MAX_CHARS - 1)}…` : said;
    const code = cause instanceof UnlinkedCheckoutError ? "unlinked" : cause instanceof OffMainLineError ? "off_main_line" : landFailureCode(said);
    return code === undefined ? { reason } : { reason, code };
};

/**
 * Which kind of failure a broken land's words name, so no client reads git's or the runner's English for one: the editor
 * and the phone each say the code in the reader's language and keep the words for the details. Asked again as a card goes
 * out for one kept without a code, by a sandbox from before the kind was told apart. Undefined for words that are no
 * tool's, which are a sentence of the sandbox's own.
 */
const landFailureCode = (said: string): string | undefined => {
    // allow(dependency-text): Node's and Bun's spawn error when a command line passes ARG_MAX.
    if (/E2BIG|argument list too long/iu.test(said)) {
        return "too_many_paths";
    }
    // allow(dependency-text): Node's maxBuffer error, by its message or its code spelled into it.
    if (/maxBuffer|ERR_CHILD_PROCESS_STDIO_MAXBUFFER/iu.test(said)) {
        return "output_limit";
    }
    // Damaged git storage (a crash zeroed an object): the sandbox is already checking every repository about it
    // (git/integrity/crash-check.ts), and the card says so instead of quoting inflate errors.
    if (isGitCorruption(said)) {
        return "repo_corrupt";
    }
    // allow(dependency-text): our own git runner's sentence when its forker dies (@intentic/base/git).
    if (/the forker exited/iu.test(said)) {
        return "forker_exited";
    }
    if (!GIT_FAILURE.test(said)) {
        return undefined;
    }
    return LOST_LINK.test(said) ? "unlinked" : "git_refused";
};

// A kept land failure as its card reads it: whether a check or a land broke is the record's to know, not the wire's, and
// one kept without a kind is told apart now, so git's words are never the card's.
export const landFailureOnCard = ({ reason, code, at }: { readonly reason: string; readonly code?: string | undefined; readonly at: number }): LandFailure => ({
    reason,
    ...opt("code", code ?? landFailureCode(reason)),
    at,
});

// allow(dependency-text): execFile's own words in front of git's, which our git runner keeps, or git's verdict on its own.
const GIT_FAILURE = /^(?:Command failed: git\b|fatal: |error: )/u;
// Git's words for a checkout that no longer shares history with the workspace: an object or range it cannot find, or a
// link it cannot follow. Said as what it means to the reader, since "bad object 3e03077" means nothing to them.
// allow(dependency-text): git's stderr wording, untranslated here whatever the locale; an unmatched one is `git_refused`.
const LOST_LINK = /bad object|invalid symmetric difference|unknown revision|not a git repository|\.git file broken|not a valid object/iu;
