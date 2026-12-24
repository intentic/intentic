import type { CommandRun } from "@intentic/sandbox-contract/schemas/ci";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { PushStop } from "@intentic/sandbox-contract/schemas/git/push-refusal";
import { formatList } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// What a refused push says: the line under its command, naming who refused it in the words that decide what the owner
// can do about it. Everything the push printed stays in the terminal it ran in.

// A predicate following the command (drawn in the same monospace). Empty for a plain failure; the terminal already says
// the rest.
const outcomeSummary = (run: CommandRun): string => {
    if (run.timedOut === true) {
        return t(`workspace.refusalSummary.timedOut`);
    }
    if (run.status === `error`) {
        return t(`workspace.refusalSummary.couldNotRun`);
    }
    if (run.status === `cancelled`) {
        return t(`workspace.refusalSummary.cancelled`);
    }
    return ``;
};

// A hook's refusal just names the hook (what it printed is in the terminal); remote and transport failures carry git's
// own reason as the advice.
// git's own lines end how they end; the sentence around one must not add a second full stop.
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

const REFUSED_BY: Record<NonNullable<PushRun["refusedBy"]>, (reason: string | undefined) => string> = {
    hook: () => t(`workspace.refusalSummary.hook`),
    remote: (reason) => sentence(t(`workspace.refusalSummary.remote`, { reason: reason ?? t(`workspace.refusalSummary.remoteSaidNo`) })),
    transport: (reason) =>
        sentence(t(`workspace.refusalSummary.transport`, { reason: reason ?? t(`workspace.refusalSummary.transportUnreachable`) })),
};

// How many files a stopped push names before it counts the rest: the card's line, not a listing.
const NAMED_FILES = 3;
const filesNamed = (paths: readonly string[]): string => {
    const rest = paths.length - NAMED_FILES;
    return formatList([...paths.slice(0, NAMED_FILES), ...(rest > 0 ? [t(`agents.landPress.moreFiles`, { count: rest }, rest)] : [])]);
};

// A push whose remote had moved on brings those commits in by itself and goes again; this is what it says when only a
// decision gets it further, in place of git's "fetch first", which named the half it had already tried.
const stoppedSummary = (stop: PushStop): string =>
    stop.kind === `clash`
        ? t(`workspace.refusalSummary.clash`, { files: filesNamed(stop.paths) })
        : t(`workspace.refusalSummary.uncommitted`, { files: filesNamed(stop.paths) });

export const refusalSummary = (run: PushRun): string => {
    if (run.stoppedBy !== undefined) {
        return stoppedSummary(run.stoppedBy);
    }
    if (run.status === `failed` && run.timedOut !== true) {
        return run.refusedBy === undefined ? (run.reason ?? ``) : REFUSED_BY[run.refusedBy](run.reason);
    }
    if (run.status === `error` && run.reason !== undefined) {
        return sentence(t(`workspace.refusalSummary.couldNotRunBecause`, { reason: run.reason }));
    }
    return outcomeSummary(run);
};

/** Thrown when a push settles as refused, so whatever files the failure keeps its run. */
export class PushRefused extends Error {
    constructor(readonly run: PushRun) {
        super(refusalSummary(run));
    }
}

// A push the remote turned away for want of a credential, and the git host that did: what connecting that account as a
// capability fixes, so the card can lead there rather than only to the terminal. Undefined for every other refusal,
// and for a host no capability signs in to.
const CREDENTIAL_REFUSAL =
    /Authentication failed|could not read Username|terminal prompts disabled|Invalid username or (?:password|token)|returned error: 40[13]\b|Permission denied \(publickey\)|Permission to .+ denied to |Write access to repository not granted|HTTP Basic: Access denied|You are not allowed to push code to this project/i;

export const credentialHostOf = (run: PushRun): `github` | `gitlab` | undefined => {
    if (run.status !== `failed` || run.refusedBy === `hook`) {
        return undefined;
    }
    const said = `${run.reason ?? ``}\n${run.output}`;
    if (!CREDENTIAL_REFUSAL.test(said)) {
        return undefined;
    }
    if (/github\.com/i.test(said)) {
        return `github`;
    }
    return /gitlab\.com/i.test(said) ? `gitlab` : undefined;
};

// Only Git's rejected-ref verdict justifies pulling before retrying. A hook or branch-protection refusal needs its
// own fix, even if its output happens to quote the same words; a push that tried bringing the commits in and was stopped
// (`stoppedBy`) would only be stopped again.
// allow(dependency-text): Git's rejected-ref reasons, emitted in English by the daemon.
export const pushNeedsPull = (run: PushRun): boolean =>
    run.status === `failed` &&
    run.timedOut !== true &&
    run.stoppedBy === undefined &&
    (run.refusedBy === `remote` || run.refusedBy === undefined) &&
    /\[rejected\].*\((?:fetch first|non-fast-forward)\)/iu.test(`${run.reason ?? ``}\n${run.output}`);
