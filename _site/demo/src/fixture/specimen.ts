import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { TranscriptRow, TranscriptTool, TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { childReportPrompt, peerMessagePrompt, unspokenPromptRow } from "@intentic/sandbox-contract/events/agent-words";
import { jobNewsPrompt } from "@intentic/sandbox-contract/events/arrivals/job-news";
import { landedWords, movedHereWords, restartedWords, stoppedWords, waitingWords } from "@intentic/sandbox-contract/events/child-news";
import { watchWakePrompt, watchWakeRow } from "@intentic/sandbox-contract/events/watch-wake";
import { RESUME_NOTES, resumeDisclosure, resumeNoticeRow } from "@intentic/sandbox-contract/events/resume";
import { accountMovedRow, startingRow } from "@intentic/sandbox-contract/text/notice-rows";
import { NO_PRESS } from "@intentic/sandbox-contract/schemas/agent-press";
import { compactedRow, TranscriptFold } from "@intentic/sandbox-contract/transcript-fold";
import { SEAT_OFF } from "../daemon/account/seatOff";
import { seatsOff } from "../mode";
import { SUPPORT_SWEEP_PATH } from "./browserShots";
import { KEY_EXPIRE_PROGRAM, SOFT_DELETES_JOBS, SOFT_E2E_JOB, SOFT_TYPECHECK_JOB } from "./fleet";
import { queuedCard, queuedDelete, queuedPayment, queuedRelayed } from "./needs";
import { SPECIMEN_APP_PAGE, SPECIMEN_PAGE } from "./pages";
import { SPECIMEN_PAGES_TURN } from "./specimenPages";

// THE TRANSCRIPT SPECIMEN: one conversation holding every row, card, notice and fold the chat column can draw, in an
// order a real session could have produced, so the column's rhythm, type and colour are judged on one page against
// the real components. Opened as a tab only in a dev build (openChats.ts); the published demo never shows it.

export const SPECIMEN_CHAT_ID = `cnv_transcript_specimen`;

// A runner's refusal word for word as runner-dispatch.ts says it, the one that sent four subagents home on 2026-11-26.
// How the e2e suite was going, as the sandbox told the agent while it worked on: stored as the prompts they were, drawn on
// the job's own row (job-news.ts asJobNews).
const suiteNews = (elapsed: string, lines: readonly string[], skipped = 0): TranscriptRow => ({
    role: `user`,
    text: jobNewsPrompt({ job: SOFT_E2E_JOB, label: `Run the web e2e suite`, elapsed, printed: { lines, skipped, file: `/tmp/intentic-run-8f2c/out` } }),
    speaker: { kind: `sandbox` },
    sentAt: Date.now() - 15 * 60_000,
});
const OMEN_TOO_OLD = `Preparing the runner's workspace failed: the runner "omen" runs an older build (0.0.0), whose sync can lose a turn's uncommitted work, so nothing was sent there. Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.`;
const SPECIMEN_SESSION = `ses_01j9specimen`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// THE PILE ONE DISABLED ORGANIZATION LEFT (2026-10-28), as the sandbox writes it: a refusal per attempt, the re-send each
// attempt opened with, and in the specimen the move that got it through. The chat draws each run as one row
// (`@intentic/web` chatIncidents.ts), so these rows show that fold, not a pile.
const refusedAt = (at: number): TranscriptRow => {
    const fold = new TranscriptFold([], () => at);
    fold.apply({ kind: `error`, code: `claude-not-entitled`, message: SEAT_OFF, held: { ran: false } });
    return fold.rows.at(-1)!;
};
const resentRow = (): TranscriptRow => {
    const disclosure = resumeDisclosure(RESUME_NOTES.door);
    return disclosure?.kind === `notice` ? resumeNoticeRow(disclosure) : { role: `notice`, text: `Sent again.` };
};
const refusalIncident = (at: number): TranscriptRow[] => [refusedAt(at - 7 * 60_000), resentRow(), refusedAt(at - 4 * 60_000), resentRow()];

// THE BURST ONE WALL LEFT WHILE A FLEET REPORTED BACK (2026-11-23): each subagent's report woke the parent into the same
// refusal, worded in the sandbox's own paragraph, and a re-send repeated two of the reports. The chat draws it as one
// line, the reports counted on it and named on its card (`@intentic/web` NoticeRow).
const HELD_FOR_ACCOUNT = `The Claude Code account this conversation runs on cannot serve it: ${SEAT_OFF}. No other connected Claude Code account can serve right now. Once your organisation's admin turns access back on, pick this account again in the composer and send, and the message is tried on it at once. A plain send re-checks the account by itself, first 5 minutes after the refusal, then with gaps growing to 30 minutes. Or connect another Claude Code account in Sandbox ▸ Agent.`;
const heldAt = (at: number): TranscriptRow => {
    const fold = new TranscriptFold([], () => at);
    fold.apply({ kind: `error`, code: `claude-not-entitled`, message: HELD_FOR_ACCOUNT, own: true, held: { ran: false } });
    return fold.rows.at(-1)!;
};
// WHAT A FRESH SESSION IS GIVEN in place of the conversation above it: the summary a model wrote, where the work stands,
// and the latest messages as its prompt carries them, beside the notes any session opens on.
const FRESH_NOTES: readonly TurnNote[] = [
    {
        title: `Map of this project`,
        text: `## Map of this project\n\nProject areas as they are on disk now.\n\ncli        212 files · rs\ninstall     38 files · sh, ps1`,
    },
    {
        title: `Summary of the conversation so far`,
        carries: `summary`,
        text: [
            `## 1. Requests and intent`,
            `Hunt bugs in \`ic list\` and both install kits before the release. "Leave the sh kit alone: it is green on main."`,
            `## 2. Decisions`,
            `- Labels are cut on a char boundary, never on a byte: a wide glyph at the edge broke the table.\n- The sh fix lands on its own branch, so it can ship today.`,
            `## 3. Files`,
            `- \`cli/src/render.rs\`: \`cut_label\` added, covered by \`cuts_on_a_boundary\`.\n- \`install/install.ps1\`: read, not changed yet.`,
            `## 4. Pending`,
            `1. Reproduce the \`-Force\` bug against a target that already exists.\n2. Pass \`-Force\` through to \`Remove-Item\`.\n3. A Pester test for both paths.`,
        ].join(`\n\n`),
    },
    {
        title: `Where the work stands`,
        carries: `work`,
        text: `## Where the work stands\n\n- cli: 2 files changed on agent/bughunt (+48 -6)\n- Last check: cargo test, passed`,
    },
    {
        title: `Latest messages`,
        carries: `messages`,
        text: `This conversation continues from another AI runtime.\n\nPrior transcript (oldest first):\n\nUser: Hunt for bugs in the CLI before we cut the release.\n\nAssistant: Two of the five areas are done. The PowerShell kit is next.\n[used: Read cli/src/render.rs, Edit cli/src/render.rs, Bash cargo test]`,
    },
];

const sliceReport = (slug: string, title: string): TranscriptRow =>
    unspokenPromptRow(childReportPrompt({ child: `sub-${slug}`, title, failed: true, report: ``, verification: undefined }))!;
const fleetBurst = (at: number): TranscriptRow[] => {
    const slices = [
        [`sort`, `Optimizations slice: render-order sorting`],
        [`vec`, `Optimizations slice: vectors, normals, colour, random`],
        [`mat`, `Optimizations slice: render matrices`],
        [`quat`, `Optimizations slice: quaternions I`],
    ] as const;
    return [
        ...slices.flatMap(([slug, title], index) => [sliceReport(slug, title), heldAt(at - (8 - index) * 60_000)]),
        sliceReport(`vec`, slices[1][1]),
        sliceReport(`mat`, slices[2][1]),
        heldAt(at - 3 * 60_000),
        sliceReport(`det`, `Optimizations slice: deterministic elementary functions`),
        heldAt(at - 60_000),
    ];
};

// A FLEET REPORTING BACK TO BACK while the agent was busy (2026-11-25): five slices, one of which failed, each with the
// report it actually wrote. The chat draws them as one card, its outcomes a ring, one row per slice that opens into its
// own report (`@intentic/web` NoticeArrival).
const SLICE_REPORTS = [
    [`simd`, `A: SIMD normalize`, false, `omen-runner`, `**Keep.** 2.1× faster on the hot path, bit-identical across 10k random vectors.`],
    [`inv`, `B: Mat4 inverse`, false, `omen-runner`, `**Drop.** 0.98–1.02× across three runs; not worth the unsafe block.`],
    [
        `slerp`,
        `C: Quat slerp`,
        true,
        `z440`,
        "`cargo test` exited 101: 2 tests failed.\n\n```\nquat::slerp::tests::shortest_path\nquat::slerp::tests::unit_length\n```",
    ],
    [`aabb`, `D: AABB merge`, false, `omen-runner`, `**Keep.** 1.3× faster on scenes over 5k boxes, unchanged below.`],
    [
        `mul`,
        `E: Quat::mul calm native verdict run (fix only if it truly lands)`,
        false,
        `omen-runner`,
        `**Keep.** 1.8× faster with the native path; the fallback stays for wasm.`,
    ],
] as const;
const sliceFleet = (at: number): TranscriptRow[] =>
    SLICE_REPORTS.map(([slug, title, failed, machine, report], index) => ({
        ...unspokenPromptRow(
            childReportPrompt({
                child: `sub-${slug}`,
                title: `Optimizations slice: ${title}`,
                failed,
                machine,
                report,
                verification: failed ? { state: `failing`, check: `cargo test` } : { state: `verified`, check: `cargo bench` },
            }),
        )!,
        openedAt: at + index * 70_000,
    }));

// The Claude CLI's safeguard flag as a sandbox in use wrote it into a transcript, paragraphs and all.
const SAFEGUARD_FLAG = [
    `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time: Opus 5.5 is more capable and has stronger safeguards as a result, which can sometimes flag non-cybersecurity work. Claude Code can't respond to your last message with Opus 5.5.`,
    `Try rephrasing the request in a new session or change your model.`,
    `Learn more: https://support.claude.com/en/articles/8106465`,
    "Details: `[cyber]`",
    `Request ID: req_011CfmGgktqWtwzpffP3NhAk`,
].join(`\n\n`);

// A parent's message to a running child, clipped where the daemon clips one for its card.
const CHILD_MESSAGE = `I reviewed your landed code while finishing accessibility. Please check concurrent platform mutations before finalising the ownership claims: addMember/removeMember read lastAdmin and then write outside a transaction, so two admins can concurrently demote/remove each other and leave zero admins; sandbox.delete checks orgId before trashSandbox, and eraseAccount checks bound ownership before its transaction, so a concurrent bind can race the guard. Please make these constraints atomic using the platform's existing transaction/row-lock conventions and add meaningful concurrent tests where…`;

const RENDERER_BEFORE = `pub fn render(rows: &[Row]) -> String {
    let mut out = String::new();
    for row in rows {
        out.push_str(&row.label);
        out.push('\\n');
    }
    out
}
`;

const RENDERER_AFTER = `pub fn render(rows: &[Row], width: usize) -> String {
    let mut out = String::new();
    for row in rows {
        // Labels wider than the terminal are cut on a char boundary, never mid-glyph.
        out.push_str(&truncate(&row.label, width));
        out.push('\\n');
    }
    out
}
`;

const READ_BODY = [
    `     1→use std::io::{self, Write};`,
    `     2→`,
    `     3→/// One line of the sandbox list, as the renderer draws it.`,
    `     4→pub struct Row {`,
    `     5→    pub label: String,`,
    `     6→    pub state: State,`,
    `     7→}`,
    `     8→`,
    `     9→pub fn render(rows: &[Row]) -> String {`,
    `    10→    let mut out = String::new();`,
].join(`\n`);

const CHECKLIST = [
    `Hunt bugs in the one-liner Worker routes and verb table`,
    `Hunt bugs in the POSIX install scripts and sh kit`,
    `Hunt bugs in the PowerShell install scripts and ps1 kit`,
    `Hunt bugs in ic (Rust): renderer and sandbox lifecycle`,
    `Verify findings, fix the clear ones, report`,
];

const todos = (done: number, running: number): TranscriptRow[`todos`] =>
    CHECKLIST.map((content, index) =>
        index === running
            ? { content, status: `in_progress` as const, activeForm: content.replace(/^Hunt bugs in/, `Hunting in`) }
            : { content, status: index < done ? (`completed` as const) : (`pending` as const) },
    );

const read: TranscriptTool = {
    id: `tc_spec_read`,
    name: `Read`,
    category: `read`,
    status: `completed`,
    target: `ic/src/render.rs`,
    locations: [{ path: `ic/src/render.rs`, line: 1 }],
    content: [{ type: `text`, text: READ_BODY }],
};

const grep: TranscriptTool = {
    id: `tc_spec_grep`,
    name: `Grep`,
    category: `search`,
    status: `completed`,
    target: `fn render`,
    content: [{ type: `text`, text: `ic/src/render.rs:9\nic/src/list.rs:42\nic/src/doctor.rs:118` }],
};

const edit: TranscriptTool = {
    id: `tc_spec_edit`,
    name: `Edit`,
    category: `edit`,
    status: `completed`,
    target: `ic/src/render.rs`,
    locations: [{ path: `ic/src/render.rs`, line: 9 }],
    content: [{ type: `diff`, path: `ic/src/render.rs`, oldText: RENDERER_BEFORE, newText: RENDERER_AFTER }],
};

const bash: TranscriptTool = {
    id: `tc_spec_bash`,
    name: `Bash`,
    category: `execute`,
    status: `completed`,
    target: `cargo test -p ic render`,
    content: [
        {
            type: `text`,
            text: `running 6 tests\ntest render::tests::fits_width ... ok\ntest render::tests::cuts_on_char_boundary ... ok\ntest render::tests::empty_list ... ok\n\ntest result: ok. 6 passed; 0 failed; finished in 0.04s`,
        },
    ],
};

const failedBash: TranscriptTool = {
    id: `tc_spec_bash_failed`,
    name: `Bash`,
    category: `execute`,
    status: `failed`,
    target: `sh scripts/install.sh --dry-run`,
    content: [{ type: `text`, text: `scripts/install.sh: line 88: syntax error near unexpected token \`fi'\nexit status 2` }],
};

const repeatedReads: TranscriptTool[] = [1, 2, 3].map((n) => ({
    id: `tc_spec_ps_${n}`,
    name: `Read`,
    category: `read`,
    status: `completed`,
    target: `scripts/install.ps1`,
    locations: [{ path: `scripts/install.ps1`, line: n * 40 }],
}));

const subagent: TranscriptTool = {
    id: `tc_spec_agent`,
    name: `Agent`,
    category: `other`,
    status: `completed`,
    subagent: {
        kind: `subagent`,
        agentType: `Explore`,
        description: `Find every place the install scripts parse flags`,
        status: `completed`,
        toolUses: 14,
        tokens: 38_200,
        summary: `Flags are parsed in three places: install.sh (getopts), install.ps1 (param block) and the Worker's verb table. Only install.sh accepts --dry-run.`,
    },
    children: [
        { id: `tc_spec_agent_1`, name: `Grep`, category: `search`, status: `completed`, target: `--dry-run` },
        { id: `tc_spec_agent_2`, name: `Read`, category: `read`, status: `completed`, target: `scripts/install.sh` },
    ],
};

const screenshot: TranscriptTool = {
    id: `tc_spec_shot`,
    name: `Browser take screenshot`,
    category: `other`,
    status: `completed`,
    target: `Install page after the fix`,
    content: [{ type: `image`, path: SUPPORT_SWEEP_PATH }],
};

const docx: TranscriptTool = {
    id: `tc_spec_docx`,
    name: `Bash`,
    category: `execute`,
    status: `completed`,
    target: `pandoc report.md -o report.docx`,
    locations: [{ path: `report.docx` }],
    content: [{ type: `text`, text: `` }],
};

const ANSWER_MARKDOWN = [
    `Found **three real bugs** and one false alarm. The renderer one is fixed; the other two need a decision.`,
    ``,
    `### What broke`,
    ``,
    `1. \`ic list\` cut labels mid-glyph on narrow terminals — fixed in [ic/src/render.rs:9](ic/src/render.rs#L9).`,
    `2. \`install.sh --dry-run\` fails on line 88: an \`fi\` without its \`if\`.`,
    `3. The PowerShell kit ignores \`-Force\` when the target exists.`,
    ``,
    `| Area | Found | Fixed |`,
    `| --- | --- | --- |`,
    `| ic renderer | 1 | 1 |`,
    `| sh kit | 1 | 0 |`,
    `| ps1 kit | 1 | 0 |`,
    ``,
    `> The Worker's verb table looked wrong at first, but \`HEAD\` falls through to \`GET\` on purpose.`,
    ``,
    `\`\`\`sh`,
    `sh scripts/install.sh --dry-run   # still fails until the fi is fixed`,
    `\`\`\``,
].join(`\n`);

const NOTES = [
    {
        title: `Project outline`,
        text: `intentic/_sandbox: one private box per project\nintentic/_editor: the editor\nintentic/_tools: the foundation`,
    },
    { title: `Checks after landing`, text: `Run the checks that cover what you changed while you work.` },
];

const messages: TranscriptRow[] = [
    {
        role: `user`,
        sentAt: Date.now() - DAY - 2 * HOUR,
        text: `As a follow-up to mellow-wren-woh7 run a bug-hunting exploratory session that will aim to find bugs in CLI tools and scripts.`,
        notes: NOTES,
        attachments: [SUPPORT_SWEEP_PATH, `notes/bughunt-scope.md`],
        rewindIndex: 0,
        checkpointId: `chk_spec_0`,
    },
    {
        role: `assistant`,
        text: `Starting with the renderer, since \`ic list\` is what every install ends on.`,
        thinking: `The renderer and the install kits share nothing, so they can be hunted independently. Read the renderer first: it is the smallest surface and the one every user sees.`,
        tools: [read, grep],
        todos: todos(0, 0),
    },
    {
        role: `assistant`,
        text: `The label is pushed whole, whatever the terminal width. Cutting it on a char boundary and covering it with a test.`,
        tools: [edit, bash],
    },
    {
        role: `notice`,
        text: `Background job: ${SOFT_DELETES_JOBS(Date.now()).find((job) => job.id === SOFT_TYPECHECK_JOB)!.label}`,
        backgroundJob: (() => {
            const job = SOFT_DELETES_JOBS(Date.now()).find((entry) => entry.id === SOFT_TYPECHECK_JOB)!;
            return { id: job.id, label: job.label, command: job.command, startedAt: job.startedAt };
        })(),
    },
    // A row of calls alone between two job starts: the jobs, it and the next row's calls stand as one band (stepGroups.ts).
    { role: `assistant`, text: ``, tools: [grep] },
    {
        role: `notice`,
        text: `Background job: ${SOFT_DELETES_JOBS(Date.now()).find((job) => job.id === SOFT_E2E_JOB)!.label}`,
        backgroundJob: (() => {
            const job = SOFT_DELETES_JOBS(Date.now()).find((entry) => entry.id === SOFT_E2E_JOB)!;
            return { id: job.id, label: job.label, command: job.command, startedAt: job.startedAt };
        })(),
    },
    {
        role: `assistant`,
        text: `Renderer fixed. Handing the flag parsing to a helper while I try the sh kit myself.`,
        tools: [subagent, ...repeatedReads, failedBash],
        todos: todos(1, 1),
    },
    suiteNews(`41s`, [`> web@2.4.0 e2e`, `> playwright test --project=chromium --reporter=line`, ``, `Running 148 tests using 4 workers`]),
    { role: `assistant`, text: ``, tools: [read] },
    suiteNews(
        `3m`,
        [
            `2026-12-29T14:32:07Z INFO  dev server ready on http://127.0.0.1:4173 in 812ms`,
            `[chromium] › checkout/annual.spec.ts:41:5 › shows the yearly price first`,
            `[chromium] › checkout/annual.spec.ts:58:5 › keeps the coupon through a plan change`,
            `WARN  retry #1 for "restores a deleted project" (timeout 30000ms exceeded)`,
            `  1) [chromium] › projects/restore.spec.ts:22:5 › restores a deleted project`,
            `    Error: expect(locator).toHaveText("Restored") failed`,
            `      at /work/web/e2e/projects/restore.spec.ts:31:44`,
            `  63 passed, 1 failed (2.8m)`,
        ],
        57,
    ),
    ...sliceFleet(Date.now() - 3 * HOUR),
    // A long run with nothing to say yet, compacting its context between rows of thought and calls: each compaction is
    // counted on the turn's receipt rather than drawn where it stands, so the rows around it stand as one band.
    {
        role: `assistant`,
        text: ``,
        thinking: `Five reports, one with failing tests. Read C's diff before deciding whether it can be kept at all.`,
        tools: [read, grep],
    },
    compactedRow(),
    {
        role: `assistant`,
        text: ``,
        thinking: `The slerp tests fail on the boundary case C rewrote. Run them alone to be sure it is C and not the base.`,
        tools: [bash],
    },
    compactedRow(),
    { role: `assistant`, text: ``, tools: [...repeatedReads] },
    {
        role: `assistant`,
        text: `Four of five are worth keeping. C broke two tests in \`slerp\`, so I'm fixing that before anything merges.`,
        usage: { durationMs: 252_000 },
    },
    // Failures as the fold writes them: every one coded. The sandbox's own sentence is its line; a provider's words sit
    // behind a press under their kind's line; a failure nothing named is the unclassified kind.
    {
        role: `notice`,
        text: `Claude usage limit reached. Send again once it resets.`,
        noticeCode: { code: `failed`, params: { message: `Claude usage limit reached. Send again once it resets.`, error: `rate_limit`, own: true } },
    },
    {
        role: `notice`,
        text: SAFEGUARD_FLAG,
        noticeCode: { code: `failed`, params: { message: SAFEGUARD_FLAG, error: `safeguard-flagged` } },
    },
    {
        role: `notice`,
        text: `Claude Code process exited with code 143. stderr: Ignoring 13 permissions.allow entries from .claude/settings.json`,
        noticeCode: {
            code: `failed`,
            params: { message: `Claude Code process exited with code 143. stderr: Ignoring 13 permissions.allow entries from .claude/settings.json` },
        },
    },
    // Refused twice, then run on another account: one row, where it ran and why, both attempts behind its press.
    ...refusalIncident(Date.now() - 2 * HOUR),
    { ...accountMovedRow({ why: `refused`, from: `Claude Pro`, to: `Claude Max`, said: SEAT_OFF }), openedAt: Date.now() - 2 * HOUR },
    ...fleetBurst(Date.now() - HOUR),
    { role: `notice`, text: `Switched to Claude: next message starts a fresh session.` },
    { role: `notice`, text: `Sent again on the switched account, same session.` },
    { role: `notice`, text: `Continued in the same session, re-reading all of it.` },
    {
        role: `notice`,
        text: `Context is 81% full; older tool output will be trimmed first.`,
        agentNotice: { level: `warning`, source: `context-guard` },
    },
    { role: `notice`, text: `The hook "pre-commit" exited 1: lint found 2 problems.`, agentNotice: { level: `error` } },
    {
        role: `assistant`,
        text: `Restarting after the interruption: my two fixes so far are safe (checkpointed), and the hunting agents stopped mid-run. Resuming each from where it left off.`,
    },
    {
        role: `assistant`,
        text: ``,
        permission: {
            requestId: `perm_spec_run`,
            toolName: `Bash`,
            title: `Run this on rog?`,
            displayName: `Run command`,
            explain: `The safety judge is turned off, so this was decided by the standing rule alone.`,
            program: {
                text: `$d = Join-Path $env:TEMP 'bughunt-ps'; Remove-Item -Recurse -Force $d; "removed: $(-not (Test-Path $d))"; Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" | Where-Object { $_.CommandLine -like '*bughunt*' } | Measure-Object`,
                language: `bash`,
                truncated: false,
                spans: [{ start: 42, end: 70 }],
                cwd: `C:\\Users\\ada\\dev\\install-kit`,
                in: `windows`,
            },
            status: `allowed`,
        },
    },
    {
        role: `assistant`,
        text: `Two of the five areas are done. The PowerShell kit is next.`,
        todos: todos(2, 2),
    },
    {
        role: `user`,
        sentAt: Date.now() - 3 * HOUR,
        // Long enough to clamp, so the fold, its fade and its chevron are on show; the pinned title is its first line.
        text: `Good. Before you touch the PowerShell kit:\n1. Write it up as a plan, one step per fix, so I can approve it in one go.\n2. Reproduce the \`-Force\` bug against a target that already exists, not a fresh one.\n3. Leave the sh kit alone: it is green on main and should stay that way.\n4. Show me the report as a page, with the before and after of every script you changed.\n5. If anything needs a secret, ask for it on a card instead of guessing.\n6. Once I approve the plan, land it and close the issue.`,
        rewindIndex: 9,
        checkpointId: `chk_spec_9`,
    },
    // Asked for on that message: the session starts over, and its divider opens what the new one was given.
    { ...startingRow({ kind: `fresh_start`, why: `asked`, summarized: true, model: `claude-haiku-5-5` }), notes: [...FRESH_NOTES] },
    {
        role: `assistant`,
        text: ``,
        plan: {
            requestId: `plan_spec`,
            text: `1. Reproduce the \`-Force\` bug against an existing target.\n2. Fix the param block so \`-Force\` reaches \`Remove-Item\`.\n3. Add a Pester test for both paths.\n4. Re-run the whole ps1 kit.`,
            status: `approved`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        question: {
            requestId: `q_spec_answered`,
            questions: [
                {
                    question: `Should the sh fix land with this branch or on its own?`,
                    header: `Landing`,
                    multiSelect: false,
                    options: [
                        { label: `With this branch`, description: `One review, one land.` },
                        { label: `On its own`, description: `A separate branch, so it can ship today.` },
                    ],
                },
            ],
            answers: { [`Should the sh fix land with this branch or on its own?`]: [`On its own`] },
            status: `answered`,
        },
    },
    // Answered while the owner was away (settings `whenAway`): picked the agent's recommendation because nobody had been at
    // the editor for a while, picked it because they had said they were leaving, and kept one for them.
    {
        role: `assistant`,
        text: ``,
        question: {
            requestId: `q_spec_away_picked`,
            questions: [
                {
                    question: `Keep the old flag as an alias, or drop it?`,
                    header: `Old flag`,
                    multiSelect: false,
                    options: [
                        { label: `Keep it as an alias (Recommended)`, description: `Nothing that calls it today breaks.` },
                        { label: `Drop it`, description: `One spelling, but every caller has to change.` },
                    ],
                },
            ],
            answers: { [`Keep the old flag as an alias, or drop it?`]: [`Keep it as an alias (Recommended)`] },
            night: { outcome: `picked`, until: `00:00`, away: true, minutes: 45 },
            status: `answered`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        question: {
            requestId: `q_spec_away_left`,
            questions: [
                {
                    question: `Rename the CLI flag in the same change?`,
                    header: `Rename`,
                    multiSelect: false,
                    options: [
                        { label: `Yes, in the same change (Recommended)`, description: `One review.` },
                        { label: `Later`, description: `A follow-up change.` },
                    ],
                },
            ],
            answers: { [`Rename the CLI flag in the same change?`]: [`Yes, in the same change (Recommended)`] },
            night: { outcome: `picked`, until: `00:00`, away: true, left: true },
            status: `answered`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        question: {
            requestId: `q_spec_away_saved`,
            questions: [
                {
                    question: `Publish 2.4.0 to npm once the kit passes?`,
                    header: `Publish`,
                    multiSelect: false,
                    options: [
                        { label: `Publish it`, description: `Tagged and pushed tonight.` },
                        { label: `Wait for me`, description: `Left ready, unpublished.` },
                    ],
                },
            ],
            answers: { [`Publish 2.4.0 to npm once the kit passes?`]: [`Kept for them.`] },
            night: { outcome: `saved`, until: `00:00`, away: true, minutes: 45 },
            status: `answered`,
        },
    },
    {
        role: `assistant`,
        text: `The report. The numbers are the ones the hunt recorded.`,
        tools: [{ id: `tc_spec_page`, name: `Show document`, category: `other`, status: `completed` }, screenshot, docx],
        page: { ...SPECIMEN_PAGE },
    },
    {
        role: `assistant`,
        text: `Try your own numbers. Saving writes them to the report.`,
        tools: [{ id: `tc_spec_app`, name: `Show document`, category: `other`, status: `completed` }],
        page: { ...SPECIMEN_APP_PAGE },
    },
    ...SPECIMEN_PAGES_TURN,
    {
        role: `assistant`,
        text: ``,
        browserHelp: {
            requestId: `bh_spec`,
            session: `web`,
            account: `github`,
            message: `Sign in to GitHub so I can read the Actions logs for the failing install job.`,
            status: `helped`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        terminalHelp: {
            requestId: `th_spec`,
            session: `term-1`,
            message: `Type the one-time code your authenticator shows for npm.`,
            status: `declined`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        capabilityOffer: {
            requestId: `cap_spec`,
            offer: { entry: `github`, name: `GitHub`, why: `To open an issue for each bug the hunt found.` },
            status: `pending`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        paymentOffer: {
            requestId: `pay_spec`,
            offer: {
                url: `https://api.example.dev/v1/lint`,
                description: `Hosted shellcheck, per call`,
                payTo: `0x8f3c…a21d`,
                network: `base`,
                asset: `0x8335…2913`,
                assetName: `USDC`,
                amountUsd: `0.02`,
                spentTodayUsd: `0.14`,
                dailyCapUsd: `5.00`,
                why: `To lint the sh kit with the same shellcheck CI runs.`,
            },
            status: `approved`,
            receipt: { outcome: `paid`, amountUsd: `0.02`, transaction: `0x4be1…90cf`, network: `base` },
        },
    },
    // A payment the platform approves too (its host named), still waiting for the owner's yes.
    {
        role: `assistant`,
        text: ``,
        paymentOffer: {
            requestId: `pay_spec_open`,
            offer: {
                url: `https://api.datafeed.dev/v1/quotes`,
                payTo: `0x2a7e9c1b4d6f8a0c3e5b7d9f1a3c5e7b9d1f3a5c`,
                network: `eip155:84532`,
                asset: `0x036C…CF7e`,
                assetName: `USDC`,
                amountUsd: `0.25`,
                spentTodayUsd: `1.80`,
                dailyCapUsd: `5.00`,
                why: `To price the basket against today's quotes.`,
                host: `api.datafeed.dev`,
            },
            status: `pending`,
        },
    },
    // One the chain never confirmed either way: it may have gone through.
    {
        role: `assistant`,
        text: ``,
        paymentOffer: {
            requestId: `pay_spec_unsure`,
            offer: {
                url: `https://geo.example.org/v2/lookup`,
                payTo: `0x9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d`,
                network: `eip155:8453`,
                asset: `0x8335…2913`,
                assetName: `USDC`,
                amountUsd: `0.10`,
                spentTodayUsd: `0.24`,
                dailyCapUsd: `5.00`,
                why: `To place the three addresses the report names.`,
                host: `geo.example.org`,
            },
            status: `approved`,
            receipt: { outcome: `uncertain`, amountUsd: `0.10`, network: `eip155:8453` },
        },
    },
    // Card purchases (sandbox-contract CardOfferSchema): one waiting on the owner, a Link card made, and one whose card the
    // rail refused to make.
    {
        role: `assistant`,
        text: ``,
        cardOffer: {
            requestId: `card_spec_open`,
            offer: {
                merchantUrl: `https://checkout.chargers.example.eu/cart/7f2c?step=pay`,
                merchantHost: `checkout.chargers.example.eu`,
                rail: `issuing`,
                amount: `23.40`,
                amountMinor: 2340,
                currency: `eur`,
                limit: `24.57`,
                why: `To buy the replacement USB-C charger the support ticket asks for, from the shop the customer linked.`,
            },
            status: `pending`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        cardOffer: {
            requestId: `card_spec_link`,
            offer: {
                merchantUrl: `https://www.printshop.example/cart/pay`,
                merchantHost: `www.printshop.example`,
                rail: `link`,
                amount: `18.50`,
                amountMinor: 1850,
                currency: `usd`,
                limit: `19.43`,
                why: `To order the 50 event posters in the size the venue asked for.`,
            },
            status: `approved`,
            receipt: { outcome: `issued`, last4: `4242` },
        },
    },
    {
        role: `assistant`,
        text: ``,
        cardOffer: {
            requestId: `card_spec_failed`,
            offer: {
                merchantUrl: `https://tickets.example.org/order/22/pay`,
                merchantHost: `tickets.example.org`,
                rail: `issuing`,
                amount: `42.00`,
                amountMinor: 4200,
                currency: `eur`,
                limit: `44.10`,
            },
            status: `approved`,
            receipt: { outcome: `failed`, reason: `the cardholder is not active yet` },
        },
    },
    {
        role: `assistant`,
        text: ``,
        credentialOffer: {
            requestId: `cred_spec`,
            offer: {
                subject: `stripe/secret-key`,
                kind: `secret`,
                lane: `shell`,
                detail: KEY_EXPIRE_PROGRAM.text.slice(0, 48),
                why: `To check the install script's Stripe step end to end.`,
                approvers: [`ada@acme.dev`, `grace@acme.dev`],
                scope: `use`,
            },
            status: `approved`,
            receipt: { outcome: `released`, approvedBy: `grace@acme.dev` },
        },
    },
    {
        role: `assistant`,
        text: ``,
        permission: {
            requestId: `perm_spec_child_send`,
            toolName: `agents.spawn`,
            title: `Send this to a subagent on Claude Code?`,
            displayName: `Send it`,
            reason: `this turn has taken in content from outside (web), and a subagent would spend the owner's accounts on its say-so`,
            alwaysLabel: `Allow for the rest of this turn`,
            child: {
                move: `send`,
                child: `sub-brisk-otter-4k2m`,
                task: `Harden institutional governance and ownership in Intentic`,
                message: CHILD_MESSAGE,
                provider: `claude`,
                model: `claude-opus-5-5`,
                effort: `xhigh`,
                on: `here`,
            },
            status: `allowed`,
        },
    },
    {
        role: `notice`,
        text: `The STRIPE_SECRET_KEY secret`,
        need: {
            id: `need-spec-secret`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: {
                kind: `secret`,
                name: `NPM_TOKEN`,
                where: `the publish step of scripts/release.sh`,
                hint: `starts with npm_`,
                link: `https://www.npmjs.com/settings/acme/tokens`,
                hosts: [`www.npmjs.com`, `npmjs.com`],
            },
            title: `The NPM_TOKEN secret`,
            why: `to dry-run the publish step the install script ends with`,
            status: `open`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // One whose stored value is refused, given again as a file with lines and named no host.
    {
        role: `notice`,
        text: `A new value for DEPLOY_SSH_KEY`,
        need: {
            id: `need-spec-secret-replace`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: { kind: `secret`, name: `DEPLOY_SSH_KEY`, where: `ssh to staging.acme.dev as deploy`, replace: true, multiline: true },
            title: `A new value for DEPLOY_SSH_KEY`,
            why: `staging.acme.dev answered "Permission denied (publickey)" three times, and the key's comment names the old laptop: the host was rebuilt last week and only takes the key made since`,
            status: `open`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // A connection whose sign-in is the whole setup: the card leads with Connect Google and folds the rest (needs/needForm.ts).
    {
        role: `notice`,
        text: `Connect Google Workspace`,
        need: {
            id: `need-spec-google`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: { kind: `capability`, entry: `google`, name: `Google Workspace`, mode: `connect` },
            title: `Connect Google Workspace`,
            why: `to read the checkout receipts Stripe mails to billing@acme.dev and file the failed ones as issues (needs Gmail read)`,
            status: `open`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // Another of the owner's own sandboxes, paired from the card itself (needs/contacts/NeedContactPairBody.vue).
    {
        role: `notice`,
        text: `Make api-staging a contact`,
        need: {
            id: `need-spec-contact-pair`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: { kind: `contact-pair`, sandbox: `api-staging` },
            title: `Make api-staging a contact`,
            why: `to have it replay yesterday's failed webhooks against the staging database`,
            status: `open`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // How needs read once they are over: a change you applied, one a teammate declined with a word for the agent, and one
    // met while the conversation was idle, so the agent has not heard yet.
    {
        role: `notice`,
        text: `Change Windows PC ("ada-pc")`,
        need: {
            id: `need-spec-change`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: {
                kind: `capability`,
                entry: `windows`,
                name: `Windows PC`,
                mode: `change`,
                instance: `ada-pc`,
                changes: { control: `on`, write: `on` },
            },
            title: `Change Windows PC ("ada-pc")`,
            why: `Read the Windows GitHub runner diagnostic logs to explain two jobs that lost communication before producing step logs.`,
            status: `met`,
            outcome: `Windows PC "ada-pc" now has the change applied.`,
            told: `turn`,
            answeredBy: `ada@acme.dev`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    {
        role: `notice`,
        text: `Add ffmpeg to the sandbox image`,
        need: {
            id: `need-spec-declined`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: { kind: `environment`, tool: `ffmpeg`, steps: `RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg` },
            title: `Add ffmpeg to the sandbox image`,
            why: `to cut the install walkthrough video for the pull request`,
            status: `declined`,
            outcome: `They said: use the gif the docs build already makes, no rebuild for this`,
            told: `turn`,
            answeredBy: `grace@acme.dev`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    {
        role: `notice`,
        text: `The SENTRY_AUTH_TOKEN secret`,
        need: {
            id: `need-spec-untold`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: { kind: `secret`, name: `SENTRY_AUTH_TOKEN`, where: `the release step's source map upload` },
            title: `The SENTRY_AUTH_TOKEN secret`,
            why: `to upload the install script's source maps with the release`,
            status: `met`,
            outcome: `SENTRY_AUTH_TOKEN is stored.`,
            answeredBy: `ada@acme.dev`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // Words that reached the wrong sandbox, offered to the one whose project they are about.
    {
        role: `notice`,
        text: `Send your message to docs-site`,
        need: {
            id: `need-spec-redirect`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: {
                kind: `redirect`,
                target: `docs-site`,
                targetName: `docs-site`,
                person: `ada@acme.dev`,
                words: `The install page still says Node 22. Change it to 26 and check the commands under it.`,
                project: `acme/docs`,
            },
            title: `Send your message to docs-site`,
            status: `open`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    // Calls the owner's guardrails queued: the delete on ada-air the
    // flaky-signup agent is waiting on, drawn live from the needs fixture so answering it here settles it in place, then
    // a secret send allowed and spent, and a payment over the cap declined with a word back.
    { role: `notice`, text: `Run this on ada-air?`, need: queuedDelete(Date.now()) },
    { role: `notice`, text: `Run this on ada-pc?`, need: queuedRelayed(Date.now()) },
    { role: `notice`, text: `Pay $3.20 to api.weatherkit.dev?`, need: queuedPayment(Date.now()) },
    { role: `notice`, text: `Pay 4.99 EUR by card at shop.acme.dev?`, need: queuedCard(Date.now()) },
    {
        role: `notice`,
        text: `Send SENTRY_AUTH_TOKEN to sentry.acme.dev?`,
        need: {
            id: `need-spec-queued-send`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: {
                kind: `queued`,
                call: {
                    gate: `secret-send`,
                    secrets: [`SENTRY_AUTH_TOKEN`],
                    tool: `Bash`,
                    text: `curl -sf -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" https://sentry.acme.dev/api/0/projects/acme/install/releases/`,
                    hosts: [`sentry.acme.dev`],
                    place: `sentry.acme.dev`,
                },
                useCase: `secrets.newHost`,
                item: `SENTRY_AUTH_TOKEN`,
                source: `outside`,
                because: `this turn took in outside content (a fetched web page)`,
                explain: `SENTRY_AUTH_TOKEN may go to sentry.io, and this command would send it to sentry.acme.dev.`,
                key: `q-spec-send`,
                usedAt: Date.now() - HOUR + 6 * 60_000,
            },
            title: `Send SENTRY_AUTH_TOKEN to sentry.acme.dev?`,
            status: `met`,
            outcome: `Allowed: the agent is woken to make it again exactly as it was queued (sending SENTRY_AUTH_TOKEN past its host guard), and it runs once.`,
            told: `turn`,
            answeredBy: `ada@acme.dev`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR + 6 * 60_000,
        },
    },
    {
        role: `notice`,
        text: `Pay $12.50 to api.datafeed.dev?`,
        need: {
            id: `need-spec-queued-pay`,
            conversationId: SPECIMEN_CHAT_ID,
            subject: {
                kind: `queued`,
                call: {
                    gate: `payment`,
                    amountUsd: `12.50`,
                    payTo: `0x8f3cA2b19e7D4c5a6B0e1F2d3C4b5A6978e9d0c1`,
                    host: `api.datafeed.dev`,
                    network: `base`,
                    method: `GET`,
                    url: `https://api.datafeed.dev/v1/fx/history?pair=EURUSD&days=365`,
                },
                useCase: `payments`,
                source: `cap`,
                because: `$12.50 is above the owner's cap for payments made unasked`,
                key: `q-spec-pay`,
            },
            title: `Pay $12.50 to api.datafeed.dev?`,
            status: `declined`,
            outcome: `They said: use the free ECB rates, a year of history is not worth paying for`,
            told: `turn`,
            answeredBy: `grace@acme.dev`,
            createdAt: Date.now() - HOUR,
            updatedAt: Date.now() - HOUR,
        },
    },
    {
        role: `assistant`,
        text: `Written in your voice, so the record says why the ps1 fix waited.`,
        placed: true,
    },
    {
        role: `user`,
        errand: `ci-fix`,
        text: `The CI pipeline for the workspace repo "intentic" failed on branch main. Investigate and fix it.\n\nFailed jobs: install-scripts.\n\n--- what failed ---\n[install-scripts] scripts/install.sh: line 88: syntax error near unexpected token \`fi'\nscripts/install.sh: line 88: \`   fi'\nERROR: process exited with code 2`,
    },
    // News of a job whose own row is not in this turn, as a page of the record that begins under it holds: it stands for the job.
    {
        role: `user`,
        text: jobNewsPrompt({ job: `job_paged_out`, label: `Start building the kernel and base, detached`, elapsed: `3m`, waiting: `npx create-thing`, printed: { lines: [`the app: 1.491.0, the newest release`, `81 Intel processors, 8789730 bytes`, `linux-7.3.11.tar.xz`, `microcode`], skipped: 0, file: `/tmp/out` } }),
        speaker: { kind: `sandbox` },
        sentAt: Date.now() - 51 * 60_000,
    },
    {
        ...watchWakeRow(
            watchWakePrompt({
                outcome: `met`,
                id: `watch-316`,
                note: `CI run 316 on intentic/intentic`,
                elapsed: `43m`,
                command: `gh run view 316 --json status,conclusion`,
                exitCode: 0,
                output: `{"status":"completed","conclusion":"success"}`,
            }),
        )!,
        openedAt: Date.now() - 50 * 60_000,
    },
    // What the sandbox tells the agent about its subagents between start and report: four one runner turned away, as one
    // block on the owner's edge (NoticeNews.vue). The first is stored as an older record holds it, as the owner's words,
    // which the chat reads back as the news it is (child-news.ts asChildNews).
    {
        role: `user`,
        text: movedHereWords({ child: `sub-bunny-5g4a`, title: `#8 Lighter pnpm dev: measure and cut dev-server memory` }, `omen`, OMEN_TOO_OLD),
        speaker: { kind: `sandbox` },
        sentAt: Date.now() - 49 * 60_000,
    },
    ...[
        [`sub-moon-4rfr`, `#2 Targeted memory reclaim instead of global drop_caches`],
        [`sub-tuna-25dq`, `#1 Propose a WSL VM size that fits the PC (card)`],
        [`sub-beaver-rhst`, `#6 Sleep idle local sandboxes when their PC is short of memory`],
    ].map(([child, title]) => ({
        ...unspokenPromptRow(movedHereWords({ child: child!, title }, `omen`, OMEN_TOO_OLD))!,
        openedAt: Date.now() - 49 * 60_000,
    })),
    {
        ...unspokenPromptRow(
            childReportPrompt({
                child: `sub-brisk-otter-4k2m`,
                title: `Webhook tests`,
                failed: false,
                machine: `omen`,
                verification: { state: `verified`, check: `pnpm test webhooks` },
                report: [
                    `**4 tests written, all passing.** They cover the retry path, a malformed signature, an expired timestamp and a replayed delivery.`,
                    ``,
                    `The replay case found that a second delivery with the same id was accepted inside the 5-minute window; it now answers 409.`,
                    ``,
                    `- \`webhooks/verify.test.ts\`: 3 new cases`,
                    `- \`webhooks/retry.test.ts\`: 1 new case`,
                    `- \`webhooks/verify.ts\`: idempotency check before the signature`,
                ].join(`\n`),
            }),
        )!,
        openedAt: Date.now() - 48 * 60_000,
    },
    // News that says different things, back to back: one block, each subagent with its own word and tone.
    {
        ...unspokenPromptRow(
            stoppedWords(
                { child: `sub-kite-2m9d`, title: `#5 Trim the WSL page cache on idle` },
                `its allowance never reopened. Send it again to run it.`,
            ),
        )!,
        openedAt: Date.now() - 47 * 60_000,
    },
    {
        ...unspokenPromptRow(landedWords({ child: `sub-wren-7c1a`, title: `#7 Memory card copy` }, [`intentic`]))!,
        openedAt: Date.now() - 47 * 60_000,
    },
    {
        ...unspokenPromptRow(restartedWords({ child: `sub-fox-81aa`, title: `#3 Report stranded VM memory in the host reading` }))!,
        openedAt: Date.now() - 47 * 60_000,
    },
    // A long report nothing checked, folded to a screenful: the card the owner sees most (2026-12-03).
    {
        ...unspokenPromptRow(
            childReportPrompt({
                child: `cnv_soft_deletes`,
                title: `W1 r6`,
                failed: false,
                verification: { state: `unproven` },
                report: [
                    "New sandboxes now start with `leanRustBuilds` on, and existing sandboxes keep it off until their owner switches it on. The focused tests pass, oxlint is clean, and a type check of the edited files found no errors.",
                    ``,
                    "**What changed (in `intentic/`):**",
                    ``,
                    "- **The default:** `_shared/sandbox-contract/src/schemas/settings.ts` now has `leanRustBuilds` default to `true`. I updated the comment and the setting's description.",
                    "- **Existing sandboxes:** a migration writes `false` for every sandbox whose settings predate the change, so nothing flips under an owner.",
                    "- **Tests:** `settings.test.ts` covers both the new default and the migration.",
                ].join(`\n`),
            }),
        )!,
        openedAt: Date.now() - 46.5 * 60_000,
    },
    // A later failure on main told to its fix agent, as a record from before the Pipelines extension named the errand
    // holds it: read by its opening as the sandbox's words, never a bubble of the owner's (ci-fix-prompts.ts).
    {
        role: `user`,
        text: [
            `More of main's CI failed: run 46758128754 failed 2 jobs: "verify-core / verify", "verify-platform / verify", on main of "intentic". It is a later run, at commit 176fb5c. The run is still going, so these are the jobs that have failed in it so far; any that fails later in it is sent to you as it fails, so start on these now. If what you already changed covers them (the run's commit predates your change), say so and change nothing; otherwise fix them too, every cause, then end your turn.`,
            `--- what failed ---\n2 failed jobs:\n- [verify-core / verify] src/hosts/host-seed.ts(100,15): error TS2739`,
        ].join(`\n\n`),
        sentAt: Date.now() - 46 * 60_000,
    },
    // A turn that ran on a harness profile short of the full one: the turn's receipt says "Ran as Lean", its row what
    // Lean left out (ContextTrim.profile, sandboxNotice.ts harnessLine).
    startingRow({ kind: `context_trim`, window: 40_000, omitted: [`Working in this sandbox`], base: true, profile: `lean` }),
    { role: `assistant`, text: ``, tools: [grep] },
    // Two subagents one runner turned away with the agent working between them (2026-12-01): a block each.
    {
        ...unspokenPromptRow(
            movedHereWords({ child: `sub-mirror-qgb8`, title: `Catch @intentic/sandbox up with audio listening commit` }, `omen`, OMEN_TOO_OLD),
        )!,
        openedAt: Date.now() - 46 * 60_000,
    },
    { role: `assistant`, text: ``, tools: [read] },
    {
        ...unspokenPromptRow(
            movedHereWords({ child: `sub-jar-rzxq`, title: `Catch web and demo up with audio listening commit` }, `omen`, OMEN_TOO_OLD),
        )!,
        openedAt: Date.now() - 46 * 60_000 + 8_000,
    },
    { role: `assistant`, text: ``, tools: [grep] },
    // A subagent waiting after a sibling that failed, stored as the owner's chat held it before the chat could read it
    // (2026-12-15, drawn then as six lines of the owner's own bubble): its name over what blocks it, by that sibling's title.
    {
        role: `user`,
        text: waitingWords(
            { child: `sub-pale-wren-6t2v`, title: `Bill the new plans from the billing tables` },
            [`sub-quiet-fern-2x7c`],
            [{ child: `sub-quiet-fern-2x7c`, stands: `failed` }],
        ),
        speaker: { kind: `sandbox`, source: `subagents` },
        sentAt: Date.now() - 45 * 60_000,
    },
    { role: `assistant`, text: ``, tools: [read] },
    // Words of the sandbox no reader has a name for: one quiet line of their opening, never the owner's bubble (errands.ts).
    {
        role: `user`,
        text: "Capacity is back on claude: the account Work can serve again (it was spent). Your child `sub-kite-2m9d` on claude is failed or paused: send it a follow-up, or cancel a booked re-run and spawn again, rather than waiting for the re-run's own time.",
        speaker: { kind: `sandbox`, source: `capacity` },
        sentAt: Date.now() - 44 * 60_000,
    },
    {
        role: `user`,
        text: "Fan-out `Check the picks scored 3` (run `wfr-16258588-f933`) finished: 11 agent calls, 2 failed.\n\nWhat it returned:\n```json\n[\n  { \"pick\": \"t3code\", \"score\": 3, \"kept\": true },\n  { \"pick\": \"openbot\", \"score\": 1, \"kept\": false }\n]\n```\n\nIts workers' changes reached your checkout the way any subagent's do. What it returned is its workers' own account: check what matters before you build on it.",
        speaker: { kind: `sandbox` },
        sentAt: Date.now() - 43 * 60_000,
    },
    {
        role: `assistant`,
        text: ANSWER_MARKDOWN,
        todos: todos(4, -1),
        usage: { durationMs: 728_000 },
    },
    { role: `notice`, text: `Finished: ready to land from this agent's review.`, noticeCode: { code: `landHeld` } },
    { role: `user`, text: `Continue`, sentAt: Date.now() - 20 * 60_000 },
    {
        role: `assistant`,
        text: ``,
        permission: {
            requestId: `perm_spec_child_spawn`,
            toolName: `agents.spawn`,
            title: `Start a subagent on Claude Code?`,
            displayName: `Start it`,
            reason: `this turn has taken in content from outside (web), and a subagent would spend the owner's accounts on its say-so`,
            alwaysLabel: `Allow for the rest of this turn`,
            // What the daemon says of outside content in the turn, in the owner's words, beside the agent-facing reason.
            outside: `a message from another conversation, \`link-vine-6f4e\``,
            child: {
                move: `spawn`,
                task: `Fix the ps1 kit's -Force handling`,
                message: `## Background\nThe install kit has two halves: \`scripts/install.ps1\` for Windows and \`scripts/install.sh\` for the rest. Another agent owns the sh kit.\n\n## Goal\nReproduce the -Force bug against an existing target directory, then fix the param block so -Force reaches Remove-Item.\n\n## Rules\n- Add a Pester test covering both paths (target exists, target missing).\n- Do not touch the sh kit.\n\n## Done when\nThe whole ps1 kit passes on Windows PowerShell 5.1 and pwsh 7. Report what you changed, the test output, and anything that looked wrong but was out of scope.`,
                headings: [`Background`, `Goal`, `Rules`, `Done when`],
                provider: `claude`,
                model: `claude-opus-5-5`,
                effort: `xhigh`,
                on: `here`,
            },
            status: `pending`,
        },
    },
    {
        role: `assistant`,
        text: ``,
        question: {
            requestId: `q_spec_live`,
            questions: [
                {
                    question: `Which fix should go first?`,
                    header: `Order`,
                    multiSelect: false,
                    options: [
                        {
                            label: `sh kit (Recommended)`,
                            description: `Breaks every dry run today.`,
                            preview: `scripts/install.sh:88\n-   fi\n+   fi  # closes the if on line 71`,
                        },
                        { label: `ps1 kit`, description: `Only bites when the target already exists.` },
                    ],
                },
                // Nothing to pick from, and a secret: the card is its masked field.
                { question: `Which token publishes the kits to staging?`, header: `Token`, multiSelect: false, secret: true, options: [] },
            ],
            status: `pending`,
        },
    },
];

export const SPECIMEN_TRANSCRIPT = {
    sessionId: SPECIMEN_SESSION,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: `acc_claude_demo`,
    messages,
};

// The board's card for it: a finished run with its two background jobs, so the job rows have live state to read.
export const specimenCard = (now: number): AgentSummary => ({
    id: SPECIMEN_CHAT_ID,
    startIn: `intentic`,
    sessionId: SPECIMEN_SESSION,
    title: `Transcript specimen: every row the chat draws`,
    status: `ready`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-opus-5-5`,
    account: `acc_claude_demo`,
    branch: `agent/transcript-specimen`,
    // Started from a branch of the storefront rather than the main line: its card says so, and its land commits there.
    branches: [{ repo: `web`, branch: `feature/annual-copy` }],
    base: `4f1c8ab`,
    autoLand: false,
    costUsd: 2.41,
    inputTokens: 212_000,
    outputTokens: 18_400,
    updatedAt: now - 60_000,
    seenAt: now - 60_000,
    attention: { plan: false, question: true, permission: false, capability: false, credential: false, conflict: false },
    turns: 4,
    toolUses: 31,
    jobs: SOFT_DELETES_JOBS(now).map(({ command: _command, ...job }) => job),
});

// A CONVERSATION AN ORGANIZATION REFUSED: a peer's message refused twice by an organization that turned Claude Code off on
// the Claude Pro account. Under `?seats=off` (mode.ts) no Claude account can take it: the chat draws the refusals as one
// row and its card asks a person for the fix (`@intentic/web` ChatContinueStrip, accessWall.ts) instead of offering
// Continue. Otherwise the sandbox moved it to Claude Max: the chat's row says where it ran and why, and the board's card
// says where it went instead of "No access" (agentStatus-chips.ts cardLine).
export const ACCESS_WALL_CHAT_ID = `cnv_access_wall_specimen`;
const REFUSED_ACCOUNT = `acc_claude_demo_2`;
const MOVED_TO = `acc_claude_demo`;

const accessWallMessages = (): TranscriptRow[] => [
    ...[
        unspokenPromptRow(
            peerMessagePrompt({ from: `stout-raven-owob`, title: `Investigate chat 502 errors`, message: `Can you check the 502s on /chat?` }),
        ),
    ].flatMap((row) => row ?? []),
    { role: `notice`, text: `Rebased onto your latest 53 commits while this agent waited.`, noticeCode: { code: `synced`, params: { commits: 53 } } },
    ...(seatsOff
        ? refusalIncident(Date.now()).slice(0, 3)
        : [...refusalIncident(Date.now()), accountMovedRow({ why: `refused`, from: `Claude Pro`, to: `Claude Max`, said: SEAT_OFF })]),
];

export const accessWallTranscript = () => ({
    sessionId: `ses_01j9accesswall`,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: seatsOff ? REFUSED_ACCOUNT : MOVED_TO,
    messages: accessWallMessages(),
});

export const accessWallCard = (now: number): AgentSummary => ({
    id: ACCESS_WALL_CHAT_ID,
    startIn: `intentic`,
    title: `Investigate chat 502 errors`,
    status: `error`,
    failureCode: `claude-not-entitled`,
    failure: SEAT_OFF,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-opus-5-5`,
    account: seatsOff ? REFUSED_ACCOUNT : MOVED_TO,
    branch: `agent/chat-502s`,
    base: `4f1c8ab`,
    autoLand: false,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    updatedAt: now - 4 * 60_000,
    seenAt: now - 60_000,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    turns: 2,
    toolUses: 0,
});

// TWO CONVERSATIONS A PRESS WOULD ONLY SEND INTO THE SAME WALL (2026-11-05: Continue pressed twenty times into one). The
// first one's own copy of the workspace will not come up, past the one repair the sandbox makes by itself: refused at the
// door, coded `workspace-broken`, an earlier turn's repair said above it. The second failed the same way three turns in a
// row before the model answered, with nothing coded. The daemon offers no Continue for either (`press: none`), and the chat
// offers the ways out instead (`@intentic/web` ChatWayOutStrip, wayOut.ts). Dev builds only, beside the specimen.
export const WORKSPACE_BROKEN_CHAT_ID = `cnv_workspace_broken_specimen`;
export const REPEATED_FAILURE_CHAT_ID = `cnv_repeated_failure_specimen`;
// The third runs on a runner whose build is too old for its turns, and no update got it there (2026-12-28).
export const RUNNER_UNFIT_CHAT_ID = `cnv_runner_unfit_specimen`;

// The sandbox's sentence and the namespace holder's own error after it, as setup-refusal.ts writes them.
const WORKSPACE_BROKEN = `This conversation's copy of the workspace could not be set up, and setting it up again did not help. Nothing ran, and sending again will fail the same way: continue in a new conversation, which gets a copy of its own. (namespace setup exited 1: bwrap: Can't make overlay mount on /newroot/work/intentic with options lowerdir=/work/intentic,upperdir=/history/overlays/cnv_workspace_broken_specimen/upper: Invalid argument)`;
const REPEATED_FAILURE = `Claude Code process exited with code 1. stderr: Error: spawn /opt/claude/cli.js EACCES\n    at ChildProcess._handle.onexit (node:internal/child_process:286:19)`;

const RUNNER_UNFIT = `Preparing the runner's workspace failed: the runner "omen" runs an older build (1.431.0), whose sync can lose a turn's uncommitted work, so nothing was sent there. Its release channel has no newer build yet. Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.`;

const failedRow = (event: Parameters<TranscriptFold[`apply`]>[0]): TranscriptRow => {
    const fold = new TranscriptFold([], () => Date.now());
    fold.apply(event);
    return fold.rows.at(-1)!;
};
const continuedRow = (): TranscriptRow => {
    const disclosure = resumeDisclosure(RESUME_NOTES.continued);
    return disclosure?.kind === `notice` ? resumeNoticeRow(disclosure) : { role: `notice`, text: `Continued.` };
};

export const workspaceBrokenTranscript = () => ({
    sessionId: `ses_01j9workspacebroken`,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: `acc_claude_demo`,
    messages: [
        { role: `user`, text: `Add a retry with backoff to the upload client in web/src/uploads.` },
        startingRow({ kind: `workspace_repaired`, layers: 2 }),
        {
            role: `assistant`,
            text: `Added \`withBackoff\` around \`uploadChunk\`: three tries, 250 ms doubling, and a 4xx is never retried. The upload tests pass.`,
        },
        {
            role: `user`,
            text: `Now cover the timeout path with a test: a chunk that never answers is retried, then the upload fails with a clear error.`,
        },
        failedRow({ kind: `error`, code: `workspace-broken`, message: WORKSPACE_BROKEN, own: true, held: { ran: false } }),
    ] satisfies TranscriptRow[],
});

export const runnerUnfitTranscript = () => ({
    sessionId: `ses_01j9runnerunfit`,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: `acc_claude_demo`,
    messages: [
        { role: `user`, text: `Sort the settlement list by name, and keep the player's own first.` },
        { role: `assistant`, text: `The list sorts by name now, with the player's own settlements first. The ranking tests pass.` },
        { role: `user`, text: `Now play one round against it and tell me whether the order holds.` },
        failedRow({ kind: `error`, code: `runner-unfit`, message: RUNNER_UNFIT }),
    ] satisfies TranscriptRow[],
});

export const repeatedFailureTranscript = () => ({
    sessionId: `ses_01j9repeatedfailure`,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: `acc_claude_demo`,
    messages: [
        { role: `user`, text: `Regenerate the OpenAPI client from api/openapi.yaml and fix the call sites that break.` },
        failedRow({ kind: `error`, message: REPEATED_FAILURE }),
        continuedRow(),
        failedRow({ kind: `error`, message: REPEATED_FAILURE }),
        continuedRow(),
        failedRow({ kind: `error`, message: REPEATED_FAILURE }),
    ] satisfies TranscriptRow[],
});

const wallCard = (now: number, over: Pick<AgentSummary, `id` | `title`> & Partial<AgentSummary>): AgentSummary => ({
    startIn: `web`,
    status: `error`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-opus-5-5`,
    account: `acc_claude_demo`,
    base: `4f1c8ab`,
    autoLand: false,
    costUsd: 0.31,
    inputTokens: 21_000,
    outputTokens: 1_400,
    updatedAt: now - 2 * 60_000,
    seenAt: now - 60_000,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    turns: 2,
    toolUses: 6,
    press: NO_PRESS,
    ...over,
});

export const workspaceBrokenCard = (now: number): AgentSummary =>
    wallCard(now, {
        id: WORKSPACE_BROKEN_CHAT_ID,
        title: `Retry with backoff in the upload client`,
        branch: `agent/upload-backoff`,
        failureCode: `workspace-broken`,
        failure: WORKSPACE_BROKEN,
        failureOwn: true,
    });

export const runnerUnfitCard = (now: number): AgentSummary =>
    wallCard(now, {
        id: RUNNER_UNFIT_CHAT_ID,
        title: `Sort the settlement list`,
        branch: `agent/settlement-sort`,
        runner: `omen`,
        failureCode: `runner-unfit`,
        failure: RUNNER_UNFIT,
    });

export const repeatedFailureCard = (now: number): AgentSummary =>
    wallCard(now, {
        id: REPEATED_FAILURE_CHAT_ID,
        title: `Regenerate the OpenAPI client`,
        failure: REPEATED_FAILURE,
        failureRepeats: 3,
        turns: 4,
        toolUses: 0,
    });
