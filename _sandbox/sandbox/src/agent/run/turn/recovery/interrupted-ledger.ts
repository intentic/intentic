import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../../composition.js";
import { opt } from "../../../../opt.js";
import type { JournalledTurn } from "../../../../store/journals/turn-journal.js";
import { requestSpend } from "../../../../logs/prompt-cache-log.js";
import { extensionSpentFor, jobOf, type SpentForDeps } from "../../settle/spent-for.js";

// A turn a restart cut never settled, so it never wrote its ledger row: the turns ledger (diagnostics `turns`) showed
// nothing minutes after a restart had cut every running session (2026-10-11). The boot pass that finds it in the
// journal writes the row for it, once it has decided what becomes of the turn: re-run, left on the record, given up.
// Filed as `cancelled` with the code `interrupted`, since a restart is not the provider failing: a run role's health
// (role-model-health.ts) reads an `error` row as the provider's. What it spent died with the daemon that was counting it,
// but every request it made is in the prompt-cache log, so the row carries those: 34 cut turns of four days, 22 hours of
// work, had been filed at no tokens while they read 209 M from the cache and wrote 9 M (2026-12-25). Without a price or
// its output, neither of which that log has, so it reads as unpriced.

type UsageRow = Parameters<Services["usage"]["record"]>[0];

// The code a restart's row carries, which a reader filters on.
export const INTERRUPTED_CODE = "interrupted";

// What the cut turn's requests were charged, as its row says it. A log that cannot be read leaves the row at none.
const cutSpendOf = async (services: SpentForDeps, conversationId: string, from: number, until: number): Promise<Partial<UsageRow>> => {
    try {
        const spend = await requestSpend(services.config.historyRoot, { conversationId, from, until });
        if (spend === undefined) {
            return {};
        }
        const { model, input, read, written } = spend;
        return { ...opt("model", model), turns: 1, inputTokens: input, cacheReadTokens: read, cacheCreationTokens: written, costKnown: false };
    } catch (error) {
        services.logger.warn({ err: error, conversationId }, "usage: what a turn the restart cut had spent could not be read");
        return {};
    }
};

/**
 * Appends the ledger row of a journalled turn a restart cut, saying what became of it. Fire-and-forget: a row that
 * cannot be written costs the ledger one line, never the boot.
 */
export const recordInterrupted = (services: Pick<Services, "usage" | "logger"> & SpentForDeps, entry: JournalledTurn, fate: string, now: number): void => {
    const turn = withRuntimeDefaults(entry.turn);
    const sessionId = entry.sessionId ?? entry.turn.sessionId;
    const row = {
        provider: turn.agent,
        harness: turn.harness,
        runtime: capabilitiesOf(turn.agent, turn.harness).runtime,
        ...opt("account", turn.account),
        // What was asked for: what actually ran is not on the journal.
        ...(turn.model !== undefined && turn.model !== "" ? { modelRequested: turn.model } : {}),
        outcome: "cancelled" as const,
        errorCode: INTERRUPTED_CODE,
        errorMessage: `cut by a daemon restart; ${fate}`,
        conversationId: turn.conversationId,
        ...opt("job", jobOf(turn)),
        ...opt("run", entry.run?.id),
        ...opt("sessionId", sessionId),
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costUsd: 0,
        // From its start to this boot: when the daemon died is written nowhere, so the downtime is in it too.
        durationMs: Math.max(0, now - entry.startedAt),
    };
    void Promise.all([extensionSpentFor(services, turn), cutSpendOf(services, turn.conversationId, entry.startedAt, now)])
        .then(([extension, spend]) => services.usage.record({ ...row, ...spend, ...opt("extension", extension) }))
        .catch((error: unknown) =>
            services.logger.warn({ err: error, conversationId: turn.conversationId }, "usage: the ledger row of a turn the restart cut could not be appended"),
        );
};
