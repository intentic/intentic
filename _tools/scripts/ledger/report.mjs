// THE LEDGER AS A PAGE: what each check cost and bought, where agents waited, what each turn was told besides its
// prompt, and how often turns used what the prompt describes, with the change since the previous run.

const num = (value) => (value === undefined || value === null ? "–" : Number(value).toLocaleString("en-US"));
const sec = (value) => (value === undefined ? "–" : value >= 10 ? `${Math.round(value)}` : value >= 1 ? value.toFixed(1) : value.toFixed(2));
const pct = (value) => (value === undefined ? "–" : `${value}%`);
const pctText = (part, whole) => pct(whole > 0 ? Math.round((1000 * part) / whole) / 10 : undefined);
const cell = (text) => String(text ?? "–").replaceAll("|", "\\|").replaceAll("\n", " ");

const waitCell = (wait) => (wait?.count === undefined || wait.count === 0 ? "–" : `${sec(wait.p50Seconds)} / ${sec(wait.p90Seconds)} / ${sec(wait.p99Seconds)} s · ${num(wait.totalSeconds)} s`);

const unrunCell = (unrun) => {
    const parts = Object.entries(unrun ?? {}).map(([kind, count]) => `${count} ${kind}`);
    return parts.length === 0 ? "0" : parts.join(", ");
};

const peakCell = (peak) => (peak === undefined ? "not recorded" : `p50 ${num(peak.p50Mib)} / max ${num(peak.maxMib)} MiB (${num(peak.samples)} ${peak.source ?? "samples"})`);

// The checks worth a row in the main table: those with a verdict to judge, or any cost at all.
const judged = (check) => check.verdict === "found" || check.runs?.count > 0;

const checksTable = (checks) => [
    "| Check | Runs | Wait added p50 / p90 / p99 · total | Blocks | Peak RSS | Findings (notes) | Acted ≤5 calls / fixed | Would surface anyway (exact) | No verdict |",
    "|---|---|---|---|---|---|---|---|---|",
    ...checks
        .filter(judged)
        .map((check) =>
            [
                `**${cell(check.name)}**`,
                num(check.runs?.count),
                `${waitCell(check.wait)}${check.alsoWait?.count > 0 ? `; ${waitCell(check.alsoWait)} (${cell(check.alsoWait.source)})` : ""}`,
                cell(check.blocks),
                check.peak === undefined ? "not recorded" : peakCell(check.peak),
                `${num(check.found)} (${num(check.findings)} lines)`,
                check.found > 0 ? `${pct(check.actedPct)} / ${pct(check.fixedPct)}` : "–",
                check.found > 0 ? `${pct(check.surfacedPct)} (${pct(check.surfacedExactPct)})` : "–",
                unrunCell(check.unrun),
            ].join(" | "),
        )
        .map((row) => `| ${row} |`),
];

// Files the run could not read through, named so a short count is not mistaken for a quiet fortnight.
const unreadableText = (sources) =>
    [
        ["session files", sources.sessions],
        ["transcripts", sources.transcripts],
    ]
        .filter(([, source]) => (source.unreadable ?? 0) > 0)
        .map(([what, source]) => ` ${num(source.unreadable)} ${what} could not be read (${source.unreadableFirst.join("; ")}).`)
        .join("");

const surfacedByText = (check) => {
    const parts = Object.entries(check.surfacedBy ?? {}).map(([by, count]) => `${by} ${num(count)}`);
    return parts.length === 0 ? "" : ` Would surface anyway through: ${parts.join(", ")} (a finding counts under each kind the agent ran).`;
};

const sourcesList = (checks) =>
    checks
        .filter(judged)
        .flatMap((check) => [
            `- **${check.name}**: runs from ${check.runs?.source ?? "notes"}; wait from ${check.wait?.source ?? "–"}.${check.firstSeen === undefined ? "" : ` Notes seen ${check.firstSeen.slice(0, 16)} to ${check.lastSeen.slice(0, 16)}.`}${surfacedByText(check)}${check.found > 0 && check.ranItself > 0 ? ` In ${num(check.ranItself)} (${pctText(check.ranItself, check.found)}) the agent had run that kind of check itself before the note, earlier in the turn: the stricter reading of "anyway", since a run after the note may be the note's doing.` : ""}`,
        ]);

const noticesTable = (checks) => [
    "| Note | Said | Characters | Per note |",
    "|---|---|---|---|",
    ...checks.filter((check) => !judged(check)).map((check) => `| ${cell(check.name)} | ${num(check.notes)} | ${num(check.chars)} | ${check.notes > 0 ? num(Math.round(check.chars / check.notes)) : "–"} |`),
];

const spreadRow = (label, spread) => `| ${label} | ${num(spread?.turns)} | ${num(spread?.meanChars)} (≈${num(spread?.meanTokens)} tokens) | ${num(spread?.p50Chars)} | ${num(spread?.p90Chars)} |`;

const injectedSection = (injected) => [
    "| Per Claude Code turn | Turns | Mean characters | p50 | p90 |",
    "|---|---|---|---|---|",
    spreadRow("System prompt, the sandbox's share", injected.claudeCode.systemPrompt),
    spreadRow("Hook notes after calls", injected.claudeCode.hookNotes),
    spreadRow("Stop notes", injected.claudeCode.stopNotes),
    spreadRow("The loop's own reminders (Claude Code)", injected.claudeCode.loopReminders),
    ...Object.entries(injected.turnNotes).map(([loop, spread]) => spreadRow(`Turn notes in the prompt (${loop})`, spread)),
    ...Object.entries(injected.systemPromptStored)
        .filter(([, spread]) => spread.turns > 0)
        .map(([loop, spread]) => spreadRow(`System prompt stored for the conversation (${loop})`, spread)),
    "",
    `Tokens are characters / ${injected.charsPerToken}, an estimate. The system prompt is sent every turn and read from cache after the first call.`,
    "",
    "Largest notes over the window (characters, and per Claude Code turn):",
    "",
    "| Note | Characters | Per turn |",
    "|---|---|---|",
    ...injected.byNote.slice(0, 12).map((row) => `| ${cell(row.row)} | ${num(row.chars)} | ${num(row.perTurn)} |`),
    "",
    "| Turn note | Turns carrying it | Mean characters |",
    "|---|---|---|",
    ...injected.byTurnNote.slice(0, 15).map((row) => `| ${cell(row.title)} | ${num(row.turns)} | ${num(row.meanChars)} |`),
    "",
    "| Loop reminder | Characters | Per turn |",
    "|---|---|---|",
    ...injected.byReminder.slice(0, 10).map((row) => `| ${cell(row.type)} | ${num(row.chars)} | ${num(row.perTurn)} |`),
];

const waitsSection = (waits) => [
    "| Where (transcripts) | Count | p50 / p90 / p99 · total |",
    "|---|---|---|",
    ...waits.transcripts.map((row) => `| ${cell(row.where)} | ${num(row.count)} | ${waitCell(row)} |`),
    "",
    "| Where (daemon spans, per callback) | Era | Count | p50 / p90 / p99 · total | Max |",
    "|---|---|---|---|---|",
    ...waits.spans.slice(0, 24).map((row) => `| ${cell(row.where)} | ${row.era} | ${num(row.count)} | ${waitCell(row)} | ${sec(row.maxSeconds)} s |`),
];

const capabilitiesSection = (capabilities) => [
    "| Named in the prompt | Where | Claude Code turns using it | Other loops' turns |",
    "|---|---|---|---|",
    ...capabilities.map((row) => `| \`${cell(row.name)}\` (${row.kind}) | ${cell(row.where)} | ${pct(row.claude.pct)} (${num(row.claude.used)}) | ${pct(row.otherLoops.pct)} (${num(row.otherLoops.used)}) |`),
];

// A number that moved between two runs, as `was → now`.
const moved = (was, now, format = num) => (was === now || was === undefined ? format(now) : `${format(was)} → ${format(now)}`);

/** The change from `previous` (a ledger) to `current`, as markdown lines; none when there is no previous run. */
export const deltaLines = (previous, current) => {
    if (previous === undefined) {
        return ["No previous run in this folder: this is the first."];
    }
    const before = new Map(previous.checks.map((check) => [check.id, check]));
    const rows = current.checks
        .filter(judged)
        .map((check) => {
            const was = before.get(check.id);
            return `| ${cell(check.name)} | ${moved(was?.runs?.count, check.runs?.count)} | ${moved(was?.wait?.totalSeconds, check.wait?.totalSeconds)} | ${moved(was?.found, check.found)} | ${moved(was?.actedPct, check.actedPct, pct)} | ${moved(was?.surfacedPct, check.surfacedPct, pct)} |`;
        });
    const told = (ledger, key) => ledger.injected?.claudeCode?.[key]?.meanChars;
    return [
        `Against the run of ${previous.generatedAt.slice(0, 10)} (window ${previous.window.since.slice(0, 10)} to ${previous.window.until.slice(0, 10)}):`,
        "",
        "| Check | Runs | Wait total (s) | Findings | Acted | Surfaced anyway |",
        "|---|---|---|---|---|---|",
        ...rows,
        "",
        `Per Claude Code turn, mean characters: system prompt ${moved(told(previous, "systemPrompt"), told(current, "systemPrompt"))}, hook notes ${moved(told(previous, "hookNotes"), told(current, "hookNotes"))}, Stop notes ${moved(told(previous, "stopNotes"), told(current, "stopNotes"))}, loop reminders ${moved(told(previous, "loopReminders"), told(current, "loopReminders"))}.`,
    ];
};

/** The ledger as markdown. */
export const markdownOf = (ledger, previous) => {
    const { sources } = ledger;
    const missing = ledger.missingOpenings.map((entry) => `- \`${entry.id}\` (${entry.verdict}): "${entry.anchor}" is no longer in ${entry.path}${entry.rev === undefined ? "" : `@${entry.rev.slice(0, 10)}`}`);
    return [
        `# Harness ledger, ${ledger.window.since.slice(0, 10)} to ${ledger.window.until.slice(0, 10)}`,
        "",
        `Generated ${ledger.generatedAt} by \`_tools/scripts/ledger/ledger.mjs\`. Read from ${num(sources.sessions.files)} Claude Code session files (${num(sources.sessions.main)} sessions, ${num(sources.sessions.sidechains)} subagent files, ${num(sources.sessions.turns)} turns), ${num(sources.transcripts.conversations)} daemon transcripts (turns by loop: ${Object.entries(sources.transcripts.turnsByLoop).map(([loop, turns]) => `${loop} ${num(turns)}`).join(", ")}) and ${num(sources.rollups.files)} span files. The per-edit TypeScript check was retired at ${ledger.window.perEditTypeScriptRetiredAt.slice(0, 16)}Z; "before" and "after" are either side of it.${unreadableText(sources)}`,
        "",
        "## Change since the previous run",
        "",
        ...deltaLines(previous, ledger),
        "",
        "## Checks: what each costs and buys",
        "",
        ...checksTable(ledger.checks),
        "",
        "Acted: the agent wrote a flagged file within the next 5 calls of the same turn. Fixed: for a check that runs again, the file was written later and no later note repeated a finding; for a turn-end note, every flagged file was written after it and the check's next note did not repeat one. Would surface anyway: later in the turn the agent ran its own check of that kind (a typecheck or tests for types, a linter for lint, the check runner for repository checks), or a later automatic check of that kind flagged the same file; (exact): that run's output named the file, a floor, since the agent has usually fixed it by then.",
        "",
        ...sourcesList(ledger.checks),
        ...(ledger.ownTypecheckPeaks?.after === undefined ? [] : [`- For scale, the agents' own \`lsp diag\` runs in the same queue: ${peakCell(ledger.ownTypecheckPeaks.after)}.`]),
        "",
        ...(ledger.inner.length === 0 ? [] : ["Inside the repository turn checks, findings by check:", "", ...ledger.inner.slice(0, 20).map((row) => `- ${cell(row.key)}: ${num(row.count)}`), ""]),
        "## Notes that carry no verdict",
        "",
        ...noticesTable(ledger.checks),
        "",
        "## Where agents wait",
        "",
        ...waitsSection(ledger.waits),
        "",
        "## What each turn is told besides its prompt",
        "",
        ...injectedSection(ledger.injected),
        "",
        "## What the prompt describes, and the share of turns that use it",
        "",
        ...capabilitiesSection(ledger.capabilities),
        "",
        "## Unclassified",
        "",
        ...(missing.length === 0 ? ["Every catalogued note's opening is still in its code."] : ["Catalogued notes whose opening is gone from the code (their notes count below):", "", ...missing]),
        "",
        ...(ledger.unclassified.length === 0 ? ["No note went unclassified."] : ["| Opening | Count |", "|---|---|", ...ledger.unclassified.slice(0, 25).map((row) => `| ${cell(row.opening)} | ${num(row.count)} |`)]),
        "",
    ].join("\n");
};
