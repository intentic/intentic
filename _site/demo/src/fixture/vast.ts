import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { FILED_QUOTES, matchOf, type AgentMatch, quoteOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { NO_ATTENTION } from "./fleet";

// THE VAST RECORDING (mode.ts `vast`): a sandbox a year into its work, sized after the owner's own on 2026-12-27, 135
// conversations on the board and 7,800 filed. What a search costs is decided by these numbers and by nothing the other
// modes hold, so a keystroke in the board's field is measured here.

const VERBS = [
    `Fix`,
    `Add`,
    `Redesign`,
    `Audit`,
    `Research`,
    `Move`,
    `Speed up`,
    `Document`,
    `Refactor`,
    `Investigate`,
    `Test`,
    `Remove`,
    `Polish`,
    `Rename`,
];
const AREAS = [
    `the search field`,
    `the chat panel`,
    `checkout`,
    `the sandbox settings`,
    `the agents board`,
    `the terminal`,
    `invoice export`,
    `the sidebar`,
    `Android notifications`,
    `the release pipeline`,
    `session replay`,
    `the code editor`,
    `device pairing`,
    `the archive`,
    `the onboarding checklist`,
    `component tests`,
    `the share viewer`,
    `cache headers`,
];
const ENDS = [
    `on phones`,
    `after the schema change`,
    `for new members`,
    `in dark mode`,
    `with a stable id`,
    `under load`,
    `without a reload`,
    `before the release`,
    `in Safari`,
    `across windows`,
];
const LINES = [
    `The change is in and the checks pass; the panel now keeps its place when the list above it grows.`,
    `Could you check why the search is slow when I type the first letters, and compare it with the terminal?`,
    `I traced it to the cache: every request rebuilt the index, so the second one never found the first one's work.`,
    `Please keep the sidebar as it is and move only the settings, the rest is shared with the desktop app.`,
    `Tests cover the retry and the refusal. One case is left open: a session that ends while its answer is still on the way.`,
    `The colours come from the skin now, so the contrast holds in every theme; screenshots are in the artifacts folder.`,
];
const MODELS = [
    [`claude`, `claude-opus-5-5`],
    [`claude`, `claude-sonnet-5`],
    [`codex`, `gpt-5.2-codex`],
] as const;

const MINUTE = 60_000;
const pick = <T>(from: readonly T[], at: number): T => from[at % from.length]!;

const card = (id: string, at: number, updatedAt: number): AgentSummary => {
    const [provider, model] = pick(MODELS, at * 7);
    return {
        id,
        title: `${pick(VERBS, at)} ${pick(AREAS, at * 5 + Math.floor(at / 14))} ${pick(ENDS, at * 3 + Math.floor(at / 9))}`,
        startIn: `web`,
        sessionId: `ses_${id}`,
        provider,
        harness: provider === `claude` ? `claude-code` : `native`,
        model,
        effort: `high`,
        branch: `agent/${id}`,
        base: `4f1c8ab`,
        attention: NO_ATTENTION,
        turns: 1 + (at % 5),
        status: `landed`,
        updatedAt,
        seenAt: updatedAt,
        costUsd: (at % 90) / 10,
        diff: { files: 1 + (at % 12), insertions: 7 + ((at * 37) % 400), deletions: (at * 13) % 90 },
    };
};

/** The board's own: a dozen at work, the rest finished and not filed yet, a few with agents of their own in the tray. */
export const vastFleet = (now: number): AgentSummary[] =>
    Array.from({ length: 118 }, (_, at): AgentSummary => {
        const finished = card(`vast-board-${at}`, at, now - (at + 1) * 11 * MINUTE);
        if (at < 12) {
            return { ...finished, status: `running`, startedAt: now - (at + 1) * 4 * MINUTE, activity: { tool: `Bash`, target: `pnpm test` } };
        }
        return at % 9 === 0 ? { ...finished, startedBy: `agent:vast-board-${at - 1}` } : finished;
    });

/** The archive, newest first. */
export const vastArchive = (now: number): AgentSummary[] =>
    Array.from({ length: 7_800 }, (_, at): AgentSummary => {
        const updatedAt = now - (at + 40) * 67 * MINUTE;
        return { ...card(`vast-filed-${at}`, at, updatedAt), archivedAt: updatedAt + MINUTE };
    });

const saidIn = (id: string): string | undefined =>
    id.startsWith(`vast-`) ? pick(LINES, Number(id.slice(id.lastIndexOf(`-`) + 1)) * 5 + 1) : undefined;

/** What the recording's own cards said, answered as the daemon does: the filed ones past the first are named, not quoted. */
export const vastMatches = (agents: readonly AgentSummary[], needle: string, caseSensitive: boolean): AgentMatch[] => {
    const quotes = new Map(
        LINES.filter((line) => matchOf(line, needle, caseSensitive) === `together`).map((line) => [line, quoteOf(line, needle, caseSensitive)]),
    );
    let filed = 0;
    return agents.flatMap((agent): AgentMatch[] => {
        const quote = quotes.get(saidIn(agent.id) ?? ``);
        if (quote === undefined) {
            return matchOf(agent.title ?? ``, needle, caseSensitive) === undefined ? [] : [{ id: agent.id }];
        }
        filed += agent.archivedAt === undefined ? 0 : 1;
        const text = agent.archivedAt !== undefined && filed > FILED_QUOTES ? `` : quote;
        return [{ id: agent.id, snippet: { text, speaker: `agent`, messages: 1 + (agent.id.length % 4) } }];
    });
};
