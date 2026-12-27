import type { ManifestProblem, ManifestProblemReport } from "@intentic/sandbox-contract/schemas/system";
import { t } from "@intentic/ui/i18n";
import type { AgentFix } from "../../../../models/fixes/agentFix";

// Render-ready shape for a broken settings file: `file`/`impact` are the whole collapsed row; everything else
// shows only once opened. An unknownKey problem gets the deterministic repair its remedy already names; an invalid
// entry gets an agent, since preserving its intent takes judgment. An unreadable file keeps the daemon's own remedy.

// Mirrors the repair route's two inputs (schemas/system.ts); `to` absent is a removal, present a rename. Labels
// stay short since the button follows a sentence naming the key; `spoken` restores that for a screen reader or hover.
export interface ManifestRepairAction {
    readonly key: string;
    readonly to?: string;
    readonly label: string;
    readonly spoken: string;
}

export interface ManifestLine {
    readonly text: string;
    // A rename is offered beside the removal, never applied alone, since the suggested key could be wrong.
    readonly repairs: readonly ManifestRepairAction[];
    // An invalid entry needs its author's intent preserved, not a deterministic deletion or truncation.
    readonly agentFix?: AgentFix;
}

export interface ManifestNotice {
    // Workspace-relative, exactly as the daemon reported it.
    readonly path: string;
    // Last path segment; what the row is titled with.
    readonly file: string;
    // A sortable-by-eye tag of how much stopped applying, not a complaint count.
    readonly impact: string;
    // Shown only once the row is opened; the collapsed row is just `file` and `impact`.
    readonly lines: readonly ManifestLine[];
    // The one instruction, omitted when a line already carries it (e.g. a suggested rename).
    readonly fix?: string;
}

// Daemon fragments are written to be embedded mid-sentence; this stands them alone, capitalised and ended
// exactly once.
const sentence = (text: string): string => {
    const trimmed = text.trim();
    if (trimmed === ``) {
        return trimmed;
    }
    const capitalised = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    return /[.!?]$/.test(capitalised) ? capitalised : `${capitalised}.`;
};

// How much of the file is currently not applying, in the reader's terms, not the parser's. An unreadable file
// outranks any per-key count: the whole file is off, not "1 problem".
const impactOf = (problems: readonly ManifestProblem[]): string => {
    if (problems.some((problem) => problem.kind === `unreadable`)) {
        return t(`sandbox.manifestNotice.usingDefaults`);
    }
    const count = problems.length;
    if (problems.every((problem) => problem.kind === `unknownKey`)) {
        return t(`sandbox.manifestNotice.settingsIgnored`, { count }, count);
    }
    if (problems.every((problem) => problem.kind === `invalidEntry`)) {
        return t(`sandbox.manifestNotice.entriesSkipped`, { count }, count);
    }
    return t(`sandbox.manifestNotice.problems`, { count }, count);
};

// The entry's schema violation is known, but the right correction depends on what its author meant. Workspace
// configuration is versioned, so the agent's edit lands as a reviewable change; a daemon-volume file stays in place.
const invalidEntryFix = (path: string, detail: string): AgentFix => {
    const workspaceFile = !path.startsWith(`/`);
    return {
        title: `Invalid entry in ${path}`,
        repo: workspaceFile ? `root` : undefined,
        reason: detail,
        facts: [`File: \`${path}\`.`, `The daemon skipped this entry; the remaining entries still apply.`],
        goal:
            `Open \`${path}\` and correct the skipped entry so it conforms to the current schema while preserving its intent. ` +
            `Keep every other entry unchanged. Do not delete the entry or truncate a value just to make validation pass; ` +
            `shorten or restructure it only where that preserves the configuration's meaning. Read the current schema and validate the repaired file.`,
        tree: workspaceFile ? `own` : `shared`,
    };
};

// States only what the tag above doesn't: which key, and what it was probably meant to be. Quoted since it's a
// string to search for; a suggestion is a question, since the guess could be wrong.
const lineOf = (path: string, problem: ManifestProblem): ManifestLine => {
    if (problem.kind === `unknownKey`) {
        // Buttons answer the question their own line asked, so they need no separate heading. A rename stays a question
        // until clicked: `nearestKey` guesses, so applying it silently would decide for the reader.
        const remove = {
            key: problem.detail,
            label: t(`sandbox.manifestNotice.remove`),
            spoken: t(`sandbox.manifestNotice.removeKey`, { key: problem.detail }),
        };
        return problem.suggestion === undefined
            ? { text: t(`sandbox.manifestNotice.noSuchSetting`, { key: problem.detail }), repairs: [remove] }
            : {
                  text: t(`sandbox.manifestNotice.didYouMean`, { key: problem.detail, suggestion: problem.suggestion }),
                  repairs: [
                      {
                          key: problem.detail,
                          to: problem.suggestion,
                          label: t(`sandbox.manifestNotice.rename`),
                          spoken: t(`sandbox.manifestNotice.renameKey`, { key: problem.detail, suggestion: problem.suggestion }),
                      },
                      remove,
                  ],
              };
    }
    if (problem.kind === `invalidEntry`) {
        return { text: sentence(problem.detail), repairs: [], agentFix: invalidEntryFix(path, problem.detail) };
    }
    return { text: sentence(problem.detail), repairs: [] };
};

// The one thing to do, from the daemon when it knows something the browser can't (the skew case: update the
// sandbox, not the file), otherwise said once here.
const fixOf = (problems: readonly ManifestProblem[]): string | undefined => {
    const told = problems.find((problem) => problem.fix !== undefined)?.fix;
    if (told !== undefined) {
        return told;
    }
    return problems.some((problem) => problem.kind === `unreadable`) ? t(`sandbox.manifestNotice.fixFileApplies`) : undefined;
};

export const manifestNotices = (reports: readonly ManifestProblemReport[]): ManifestNotice[] =>
    reports.map(({ path, problems }) => {
        const fix = fixOf(problems);
        return {
            path,
            // Paths arrive workspace-relative and already normalised (forward slashes), never as Windows paths.
            file: path.split(`/`).at(-1) ?? path,
            impact: impactOf(problems),
            lines: problems.map((problem) => lineOf(path, problem)),
            ...(fix === undefined ? {} : { fix }),
        };
    });
