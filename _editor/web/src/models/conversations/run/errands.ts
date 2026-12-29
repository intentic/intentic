import type { IconName } from "@intentic/ui";
import { ciFailureNamed, ciFixErrandOf } from "@intentic/sandbox-contract/briefs/ci-fix-prompts";
import { isLandFix, LAND_BREAKAGE_OPENING, LAND_FIX_OPENING } from "@intentic/sandbox-contract/events/land-breakage";
import { LAND_CONFLICT_OPENING } from "@intentic/sandbox-contract/events/land-conflict";
import type { TurnErrand } from "@intentic/sandbox-contract/schemas/speaker";
import { VERIFY_NUDGE_OPENING } from "@intentic/sandbox-contract/events/verify-nudge";
import { withoutResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { ChatMessage } from "../transcript/transcript";
import { activeLocale, t } from "@intentic/ui/i18n";

// An app-composed prompt, sent as an ordinary turn (so the agent, Stop and the queue treat it unchanged) but folded and
// rendered by its label in the transcript, not as raw text. A row names the errand it is (`TranscriptRow.errand`); a row
// recorded before rows did is recognized by the prompt's own opening paragraph, which is why every opening below stays
// byte-identical for good.

export interface Errand {
    // Shares the glyph vocabulary of whatever raised the errand (a land conflict is `sync`, matching REASON_COPY).
    readonly icon: IconName;
    // What happened, shown on the row and the pinned prompt's trailer; kept short to fit both.
    readonly label: string;
    // Why the app sent it; shown on the row itself, since the user didn't type this and is owed the reason.
    readonly detail: string;
    // What rows name it by: the errand itself and, for a fix attempt, the nudge that continues it.
    readonly kinds: readonly TurnErrand[];
    // The prompt's first paragraph, for rows older than `kinds`: composed from, and recognized by. Must stay unique and
    // stable across releases, or a reworded opening un-recognizes an already-stored errand. Absent for an errand only
    // ever recorded with its kind.
    readonly opening?: string;
    // The contract's own recogniser, where it ships one, so this side and the daemon's cannot disagree about a prompt.
    readonly matches?: (prompt: string) => boolean;
    // What this one prompt says, where it names more than the errand does (a CI failure's jobs): the row's line then
    // reads it in place of `label · detail`, since every row of a long fix saying "Sent by the sandbox" tells nothing.
    readonly lineOf?: (prompt: string) => { readonly label: string; readonly detail: string } | undefined;
}

// Names in a row's one line: the first few, the rest counted.
const JOBS_NAMED = 3;
const jobsLine = (jobs: readonly string[]): string =>
    jobs.length <= JOBS_NAMED
        ? jobs.join(`, `)
        : t(`chat.errands.jobsAndMore`, { jobs: jobs.slice(0, JOBS_NAMED).join(`, `), count: jobs.length - JOBS_NAMED }, jobs.length - JOBS_NAMED);

const errandTable = () =>
    ({
        landConflict: {
            icon: `sync`,
            label: t(`chat.errands.resolvingLandConflict`),
            detail: t(`chat.errands.sentByAppLanding`),
            kinds: [`land-conflict`],
            // The contract's, not a literal here: the fold recognises this turn too (land-conflict.ts).
            opening: LAND_CONFLICT_OPENING,
        },
        // Composed by the DAEMON, unlike the one above, so its opening is the contract's: the two ends would drift the
        // first time either was reworded on its own. Nothing sends it any more (nothing checks inside a turn; CI checks
        // what is pushed); kept so the transcripts that already hold one still read it as the sandbox's, not the user's
        // words. So are the three `land-*` errands below, retired with the check that used to run after every land.
        verifyNudge: {
            icon: `check-circle`,
            label: t(`chat.errands.checkingWorkJustDid`),
            detail: t(`chat.errands.sentBySandboxTurn`),
            kinds: [`verify-nudge`],
            opening: VERIFY_NUDGE_OPENING,
        },
        // Sent back to a conversation whose land made that check fail.
        landBreakage: {
            icon: `wrench`,
            label: t(`chat.errands.fixingWhatLandBroke`),
            detail: t(`chat.errands.sentBySandboxLand`),
            kinds: [`land-breakage`],
            opening: LAND_BREAKAGE_OPENING,
        },
        // The first prompt of a FRESH conversation started on a failed check nobody holding the work could take: the same
        // kind of chore as the follow-up above, handed to somebody new.
        landFix: {
            icon: `wrench`,
            label: t(`chat.errands.fixingFailingMainLine`),
            detail: t(`chat.errands.startedBySandboxFailingMain`),
            kinds: [`land-fix`, `land-fix-nudge`],
            opening: LAND_FIX_OPENING,
            matches: isLandFix,
        },
        // Told, while it still worked, that the check failed on what it was working on.
        landHeld: {
            icon: `wrench`,
            label: t(`chat.errands.mainFailedOnItsWork`),
            detail: t(`chat.errands.sentBySandboxHeld`),
            kinds: [`land-held`],
        },
        // The attempt at what the push checks found, and its nudge when an earlier turn ended unfixed. Retired like the
        // `land-*` ones: nothing sends it since the push checks and the refused push's hand-over went; kept so the
        // transcripts that hold one still read it as the sandbox's words.
        pushFix: {
            icon: `wrench`,
            label: t(`chat.errands.fixingPushFindings`),
            detail: t(`chat.errands.sentBySandboxPush`),
            kinds: [`push-fix`, `push-fix-nudge`],
        },
        // The attempt at a failed CI run (the Pipelines extension's ci-fix.ts), its nudge, and each later failure on main
        // said to main's one fix agent (main-fixer.ts). Rows from before the extension named the errand are read by the
        // contract's recogniser; a row whose prompt names the failed jobs says them.
        ciFix: {
            icon: `wrench`,
            label: t(`chat.errands.fixingFailedCi`),
            detail: t(`chat.errands.sentBySandboxCi`),
            kinds: [`ci-fix`, `ci-fix-nudge`],
            matches: (prompt) => ciFixErrandOf(prompt) !== undefined,
            lineOf: (prompt) => {
                const named = ciFailureNamed(prompt);
                if (named === undefined || named.jobs.length === 0) {
                    return undefined;
                }
                return { label: named.again ? t(`chat.errands.ciFailedAgain`) : t(`chat.errands.fixingFailedCi`), detail: jobsLine(named.jobs) };
            },
        },
        // Whatever else the sandbox put to the agent as a prompt (`speaker.kind` "sandbox"), that no entry above and no
        // notice has words for: matched by errandOf as the last resort, never by a prompt's words. 2026-12-15: a subagent's
        // news the chat had not been taught to read drew as the owner's own bubble, three times over. Its line says the
        // prompt's opening sentence; the words are one press away, like any errand's.
        sandboxWords: {
            icon: `server`,
            label: t(`chat.errands.fromSandbox`),
            detail: ``,
            kinds: [],
            lineOf: (prompt) => ({ label: t(`chat.errands.fromSandbox`), detail: openingOf(prompt) }),
        },
    }) as const satisfies Record<string, Errand>;

// A prompt's opening sentence as one line of plain words: code marks dropped, cut where its first sentence or line ends.
const OPENING = /^[\s\S]*?[.!?](?=\s|$)/u;
const openingOf = (prompt: string): string => {
    const line = prompt.trim().split(`\n`, 1)[0] ?? ``;
    return (OPENING.exec(line)?.[0] ?? line).replaceAll(`\``, ``);
};

// Built once per language, not per question: every user row asks which errand it is (errandOf) on every render, and
// `turnsOf` asks for every prompt on every frame a reply streams, so rebuilding the table and its fourteen translations
// per ask made a long conversation's streaming cost grow with its length. A language change rebuilds it on the next ask.
let built: { readonly locale: string; readonly table: ReturnType<typeof errandTable>; readonly all: readonly Errand[] } | undefined;
const current = (): NonNullable<typeof built> => {
    const locale = activeLocale.value;
    if (built?.locale !== locale) {
        const table = errandTable();
        built = { locale, table, all: Object.values(table) };
    }
    return built;
};

export const errands = (): ReturnType<typeof errandTable> => current().table;

/** The one line an errand's row says: what this prompt names where it names more, else the errand's own words. */
export const errandLine = (errand: Errand, message: ChatMessage): { readonly label: string; readonly detail: string } =>
    errand.lineOf?.(withoutResumeNote(message.text.trim())) ?? { label: errand.label, detail: errand.detail };

// What a prompt puts under a `--- what failed ---` line is evidence, a job's log as it was printed (the Pipelines
// extension's ci-fix.ts), and the last thing in it. Any other such line heads more prose.
const HEADED = /^--- (.+) ---\n/mu;
const LOG_HEADED = /^what failed/u;
const FENCES = /`{3,}/gu;

/** An errand's prompt as markdown, which is how the sandbox writes one: its evidence as a log block, since read as prose a
 *  log's lines run together. */
export const errandBody = (message: ChatMessage): string => {
    const text = message.text.trim();
    const headed = HEADED.exec(text);
    const title = headed?.[1];
    if (headed === null || title === undefined) {
        return text;
    }
    const under = text.slice(headed.index + headed[0].length);
    // Longer than any fence the log itself printed.
    const fence = `\``.repeat(Math.max(2, ...[...under.matchAll(FENCES)].map(([run]) => run.length)) + 1);
    const shown = LOG_HEADED.test(title) ? `${fence}log\n${under}\n${fence}` : under;
    return `${text.slice(0, headed.index)}**${title.charAt(0).toLocaleUpperCase()}${title.slice(1)}**\n\n${shown}`;
};

// Which errand a message is, if any: the one its row names, else, for a row recorded before rows named it, the one its
// prompt opens with, else any other words the sandbox spoke. Reads through withoutResumeNote, since a daemon-restarted
// turn carries the same errand's prompt behind an explanatory note; a note standing alone is a plain continuation.
export const errandOf = (message: ChatMessage): Errand | undefined => {
    if (message.role !== `user`) {
        return undefined;
    }
    const { all, table } = current();
    const named = message.errand;
    if (named !== undefined) {
        return all.find((errand) => errand.kinds.includes(named));
    }
    const text = withoutResumeNote(message.text.trim());
    const opened = all.find((errand) => errand.matches?.(text) ?? (errand.opening !== undefined && text.startsWith(errand.opening)));
    return opened ?? (message.speaker?.kind === `sandbox` && text !== `` ? table.sandboxWords : undefined);
};
