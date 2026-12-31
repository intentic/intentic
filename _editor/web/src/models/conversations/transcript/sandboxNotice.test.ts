import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { childReportPrompt, peerMessagePrompt, unspokenPromptRow } from "@intentic/sandbox-contract/events/agent-words";
import { needWakePrompt } from "@intentic/sandbox-contract/events/need-wake";
import { asSandboxWords, sandboxFollowUpPrompt, sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import { RESUME_NOTES, type ResumeReason, resumeDisclosure, resumeNoticeRow, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { timeUpPrompt, watchWakePrompt } from "@intentic/sandbox-contract/events/watch-wake";
import { foldTurn, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { setLocale } from "@intentic/ui/i18n";
import { noticeFailure, noticeLine } from "./sandboxNotice";

// The sandbox writes its notices in English with a code beside them; the chat says them in the reader's language and
// words. The rows here come from the sandbox's own fold and prompt readers, so a code it adds that the chat has no line
// for fails here.

const GIB = 1024 ** 3;
// The coded notices a turn folds to; a provider's own uncoded words have nothing to translate.
const turn = (events: readonly AgentEvent[], ending: `settled` | `stopped` = `settled`): TranscriptRow[] =>
    foldTurn([userRow(`go`, 0, [])], events, ending).filter((row) => row.role === `notice` && row.noticeCode !== undefined);
const conflicts = [
    { repo: `root`, paths: [{ path: `a.ts`, reason: `diverged` as const }], clean: 0 },
    { repo: `web`, paths: [{ path: `b.ts`, reason: `diverged` as const }, { path: `c.ts`, reason: `diverged` as const }], clean: 0 },
];
const refused: AgentEvent = { kind: `error`, code: `claude-token-refused`, message: `Token refused.`, autoResume: `scheduled` };

// Every notice the fold codes, once per wording that takes its own facts.
const FOLDED: readonly TranscriptRow[] = [
    ...turn([{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 3, blocked: [`web`, `api`] } }]),
    ...turn([{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 2, blocked: [], cause: `between-tools` } }]),
    ...turn([{ kind: `compact`, trigger: `auto` }], `stopped`),
    ...turn([{ kind: `landed`, landed: true, deps: { missing: 1, started: [`deps-1`], deferred: false } }]),
    ...turn([{ kind: `landed`, landed: true, deps: { missing: 3, started: [], deferred: true } }]),
    ...turn([{ kind: `landed`, landed: true, land: `land-1` }]),
    ...turn([{ kind: `landed`, landed: true, held: true }]),
    ...turn([{ kind: `landed`, landed: false, conflicts }]),
    ...turn([{ kind: `landed`, landed: true, into: `p1` }]),
    ...turn([{ kind: `landed`, landed: false, into: `p1`, conflicts }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `Anthropic is down.`, autoResume: `scheduled`, retries: { made: 1, max: 6 } }]),
    ...turn([{ kind: `error`, message: `Timed out.`, autoResume: `available`, retries: { made: 3, max: 3 } }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `Anthropic is down.`, autoResume: `available` }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `The sandbox lost its internet connection.`, own: true, offline: true, autoResume: `scheduled` }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `The sandbox lost its internet connection.`, own: true, offline: true, autoResume: `available` }]),
    ...turn([refused]),
    ...turn([refused, { kind: `error`, message: `401.` }]),
    ...turn([{ kind: `error`, code: `claude-token-refused`, message: `Token refused.` }]),
    ...turn([{ kind: `error`, code: `context-window-too-small`, message: `This model accepts 16,384 tokens.`, own: true }]),
    ...turn([{ kind: `error`, code: `workspace-broken`, message: `The copy could not be set up.`, own: true, held: { ran: false } }]),
    ...turn([{ kind: `error`, code: `agent-busy`, message: `This agent is already running a turn, wait for it to finish.`, own: true }]),
    // The same door refusals, once the turn had already run a tool: stopped partway, nothing held.
    ...turn([
        { kind: `tool_call`, id: `t1`, name: `Edit`, category: `edit`, status: `completed` },
        { kind: `error`, code: `sandbox-disk-low`, message: `The disk is full.`, own: true },
    ]),
    ...turn([
        {
            kind: `error`,
            code: `sandbox-memory-low`,
            message: `Sandbox memory is low.`,
            memory: { limitBytes: 16 * GIB, residentBytes: 15.9 * GIB, swapBytes: 0 },
            unattended: true,
        },
    ]),
    ...turn([{ kind: `prompt_cache`, readTokens: 305_000, writtenTokens: 2_000, kept: { forMs: 125 * 60_000, refreshes: 1 } }]),
    ...turn([{ kind: `prompt_cache`, readTokens: 0, writtenTokens: 310_000, kept: { forMs: 7 * 60_000, refreshes: 3 } }]),
    ...turn([{ kind: `context_trim`, window: 16_384, omitted: [`Skills`], base: true }]),
    ...turn([{ kind: `context_trim`, window: 40_000, omitted: [`Skills`], base: true, profile: `lean` }]),
    ...turn([{ kind: `install`, reach: `own-copy`, projects: [`video`] }]),
    ...turn([{ kind: `install`, reach: `main-tree`, projects: [`a`, ``, `b`, `c`, `d`] }]),
    ...turn([{ kind: `handoff`, mode: `carry`, tokens: 431_000 }]),
    ...turn([{ kind: `handoff`, mode: `trim`, tokens: 112_000, from: 431_000, cleared: 180 }]),
    ...turn([{ kind: `handoff`, mode: `summary`, model: `claude-haiku-5-5`, from: 431_000 }]),
    ...turn([{ kind: `handoff`, mode: `summary`, fellBack: true, reason: `All summary models refused` }]),
    ...turn([{ kind: `fresh_start`, why: `budget`, from: 182_000, model: `claude-haiku-5-5`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `cold`, from: 91_000, summarized: false }]),
    ...turn([{ kind: `fresh_start`, why: `topic`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `cleared`, summarized: false }]),
    ...turn([{ kind: `switched`, segment: `provider`, provider: `codex`, model: `gpt-5-codex`, loop: `Codex`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `account`, provider: `codex`, loop: `Codex`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `loop`, provider: `kimi`, loop: `OpenCode`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `model`, provider: `claude`, model: `claude-sonnet-5`, loop: `Claude Code`, fresh: false }]),
    ...turn([{ kind: `workspace_repaired`, layers: 3 }]),
];

// What the daemon writes outside the fold.
const DAEMON: readonly TranscriptRow[] = [
    { role: `notice`, text: `Plan approved.`, noticeCode: noticeCode({ code: `planApproved` }) },
    { role: `notice`, text: `Watching for CI.`, noticeCode: noticeCode({ code: `watching`, params: { note: `CI`, every: `5m` } }) },
    { role: `notice`, text: `Went out by itself.`, noticeCode: noticeCode({ code: `scheduledContinue`, params: { waited: `41h 3m` } }) },
    { role: `notice`, text: `Took 24m.`, noticeCode: noticeCode({ code: `timeSpent`, params: { model: 1_040_000, delegated: 245_000, wallMs: 1_440_000 } }) },
    accountMovedRow({ why: `refused`, from: `Work`, to: `Home`, said: `Your organization has disabled Claude Code.` }),
];

// A re-run's row for every reason that has one, read off the prompt the re-run was sent with.
// SAFETY: RESUME_NOTES is a literal keyed by exactly the ResumeReason names (ResumeReason is its keyof).
const RESUMED: readonly TranscriptRow[] = (Object.keys(RESUME_NOTES) as ResumeReason[]).flatMap((reason) => {
    const disclosure = resumeDisclosure(withResumeNote(`ship it`, RESUME_NOTES[reason]));
    return disclosure?.kind === `notice` ? [resumeNoticeRow(disclosure)] : [];
});

// Rows whose facts are fields of their own: a watch, an answered need, another agent's words.
const UNSPOKEN: readonly TranscriptRow[] = [
    watchWakePrompt({ outcome: `met`, id: `w1`, note: `CI run 316`, elapsed: `43m`, command: `gh run view`, exitCode: 0, output: `ok` }),
    watchWakePrompt({ outcome: `timeout`, id: `w2`, note: `CI run 316`, elapsed: `2h`, command: `gh run view`, exitCode: 1, output: `` }),
    watchWakePrompt({ outcome: `broken`, id: `w3`, note: `CI run 316`, elapsed: `5m`, command: `gh run view`, exitCode: 127, output: `` }),
    watchWakePrompt({ outcome: `restart-expired`, id: `w4`, note: `CI run 316`, elapsed: `1h`, command: `gh run view`, exitCode: undefined, output: `` }),
    timeUpPrompt({ note: `Ask how it went`, elapsed: `20m`, assistant: true }),
    needWakePrompt({ outcome: `met`, id: `n1`, title: `Connect GitHub`, why: undefined, result: `Connected.`, use: [] }),
    needWakePrompt({ outcome: `declined`, id: `n2`, title: `Connect GitHub`, why: undefined, result: `Declined.`, use: [] }),
    peerMessagePrompt({ from: `sharp-shale-htw8`, title: `Bun migration`, message: `done` }),
    peerMessagePrompt({ from: `sharp-shale-htw8`, title: undefined, message: `done` }),
    childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, report: `ported`, verification: undefined }),
    childReportPrompt({ child: `sub-x7`, title: undefined, failed: true, report: `broke`, verification: undefined }),
    childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, stopped: true, report: ``, verification: undefined }),
    childReportPrompt({ child: `sub-x7`, title: undefined, failed: false, stopped: true, report: ``, verification: undefined, machine: `omen` }),
].flatMap((prompt) => unspokenPromptRow(prompt) ?? []);

// Another sandbox's words, which only a reader draws as a notice.
const CONTACT = { label: `research-desk`, address: `lab.example.com` };
const FROM_SANDBOX: readonly TranscriptRow[] = [sandboxTaskPrompt({ ...CONTACT, task: `Cut the film.`, hops: 0 }), sandboxFollowUpPrompt(CONTACT, `Carry on.`)].map(
    (text) => asSandboxWords({ role: `user`, text }),
);

describe(`a sandbox notice, as the chat says it`, () => {
    // A row the chat has no line for falls back to the sandbox's English, whoever is reading.
    it.each([`en`, `pl`] as const)(`has a line of its own for every row the sandbox writes, in %s, with every fact filled in`, async (locale) => {
        await setLocale(locale);
        try {
            for (const row of [...FOLDED, ...DAEMON, ...RESUMED, ...UNSPOKEN, ...FROM_SANDBOX]) {
                for (const audience of [`developer`, `maker`] as const) {
                    expect(noticeLine(row, audience), row.text).toMatch(/^[^{}]+$/);
                    expect(noticeLine(row, audience), row.text).not.toMatch(/chat\.sandboxNotice|undefined|NaN/);
                }
            }
        } finally {
            await setLocale(`en`);
        }
    });

    // A provider's words, short or six paragraphs, are never the row's line: the kind's line leads, the sandbox's clause
    // follows, and the words are the row's details (2026-10-06, 10-19: long raw text "fixed", then back on another path).
    it(`leads a provider's words with their kind's line, and keeps them whole as the row's details`, () => {
        const said = `API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment. If it persists, check https://status.claude.com.`;
        const [retrying] = turn([{ kind: `error`, code: `provider-outage`, message: said, autoResume: `scheduled`, retries: { made: 1, max: 6 } }]);
        expect(noticeLine(retrying!, `developer`)).toBe(`The provider failed to answer. Retrying: attempt 2 of 6.`);
        expect(noticeFailure(retrying!)).toEqual({ line: `The provider failed to answer.`, said, ends: true });
        // A failure the sandbox worded itself is its own line, with nothing behind it to open.
        expect(noticeFailure(FOLDED.find((row) => row.noticeCode?.params?.[`error`] === `agent-busy`)!)?.said).toBeUndefined();
        // One nobody named says what its words say, and is unclassified, its words behind the press, only where they say
        // nothing (a describe of its own below).
        const [unnamed] = turn([{ kind: `error`, message: `fetch failed` }]);
        expect([noticeLine(unnamed!, `developer`), noticeFailure(unnamed!)?.said]).toEqual([`fetch failed`, undefined]);
        // Every other notice is not a failure at all.
        expect(noticeFailure(DAEMON[0]!)).toBeUndefined();
        expect(noticeFailure(UNSPOKEN[0]!)).toBeUndefined();
    });

    // A sandbox older than this app sends no code, and a newer one may send one this build has never heard of.
    it(`leaves a row with no code, or a code it does not know, to its own words`, () => {
        expect(noticeLine({ noticeCode: undefined }, `developer`)).toBeUndefined();
        expect(noticeLine({ noticeCode: { code: `somethingNew` } }, `developer`)).toBeUndefined();
        expect(noticeLine({ noticeCode: { code: `landConflict`, params: { files: `three`, repos: `root` } } }, `developer`)).toBeUndefined();
    });
});

// A FAILURE NOTHING CODED SAYS WHAT ITS WORDS SAY. A row stored before failures were coded, or one a runtime left uncoded
// (Cursor's "Connect your Cursor account again", a thrown "Claude Code returned an error result: …"), was drawn only as
// "The agent stopped on an error this app does not recognize." with what it said behind Details (2026-10-21): a spent
// allowance, a revoked sign-in and a safeguard flag among them, each recognised before.
describe(`a failure nothing coded`, () => {
    const UNRECOGNIZED = `The agent stopped on an error this app does not recognize.`;
    const lastRow = (events: readonly AgentEvent[]): TranscriptRow => foldTurn([userRow(`go`, 0, [])], events).at(-1)!;

    it(`says a row written before failures were coded by what it says, never as unrecognized`, () => {
        const said = (text: string): string | undefined => noticeLine({ text }, `developer`);
        expect(
            said(
                `Failed to authenticate. API Error: 403 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/membership/subscription?tab=quota`,
            ),
        ).toBe(`You've reached your 5-hour usage limit.`);
        expect(
            said(`Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.`),
        ).toBe(`Failed to authenticate: OAuth token revoked.`);
        expect(
            said(
                `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time.`,
            ),
        ).toBe(`The model's safeguards flagged this turn.`);
        // What it said whole is still a press away.
        expect(noticeFailure({ text: `Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again.` })?.said).toBe(
            `Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again.`,
        );
    });

    it(`draws the sandbox's own sentence a runtime left uncoded as the line, and only words that say nothing as unrecognized`, () => {
        expect(noticeLine(lastRow([{ kind: `error`, message: `Invalid API key. Connect your Cursor account again in Sandbox ▸ Agent.` }]), `developer`)).toContain(
            `Connect your Cursor account again`,
        );
        expect(noticeLine(lastRow([{ kind: `error`, message: `API Error: 500 {"type":"error"}` }]), `developer`)).toBe(UNRECOGNIZED);
    });
});

describe(`a warning the runtime went on past`, () => {
    const lastRow = (events: readonly AgentEvent[]): TranscriptRow => foldTurn([userRow(`go`, 0, [])], events).at(-1)!;

    // A warning the runtime went on past is said in its own words while the turn goes on (2026-10-21: "The agent finished
    // with a warning." over a turn still working, the warning itself behind Details).
    it(`says an advisory in its own words, never as the turn having finished`, () => {
        const said = `Codex moved this turn from gpt-5.5 to gpt-5.4 because it read as high-risk security work.`;
        const rows = foldTurn(
            [userRow(`go`, 0, [])],
            [
                { kind: `init`, model: `gpt-5.4` },
                { kind: `error`, code: `codex-advisory`, message: said },
                { kind: `delta`, text: `Working on it…` },
            ],
        );
        const advisory = rows.find((row) => row.role === `notice` && row.noticeCode !== undefined)!;
        expect([noticeLine(advisory, `developer`), noticeFailure(advisory)?.ends]).toEqual([said, false]);
        const muse = `Muse Code's approval stage could not be answered: the approval socket closed.`;
        expect(noticeLine(lastRow([{ kind: `error`, code: `codex-advisory`, message: muse }]), `developer`)).toBe(muse);
    });
});
