import type { Logger } from "pino";
import { z } from "zod";
import type { Services } from "../../../composition.js";
import { defineDocument } from "../../../store/evolution/documents.js";
import { jsonFile } from "../../../store/json-file.js";

// Accounts an org has turned Claude Code off for, kept apart from the account record: that record is a credential
// rewritten whole on every rotation, so no other writer may touch this mark. A refused account still shows full
// headroom and passes every pre-turn check, so it must be excluded from selection entirely. With turns kept off it,
// the ways back are a turn that answers on it (a person's, where no other account can serve, blocked-account.ts) and a
// press to measure again (offerSeatsAgain below). Nothing asks the provider by itself: until 2026-12-26 a one-token
// request did, every 5 to 30 minutes for as long as an account stayed off, and the owner had it removed.

const SeatRefusalSchema = z.object({
    // Epoch ms of the first refusal, kept across later ones; the only record of how long a seat has been off.
    at: z.number(),
    // Provider's own sentence, verbatim; the only part naming what an admin must switch back on, shown on the row.
    reason: z.string(),
});
export type SeatRefusal = z.infer<typeof SeatRefusalSchema>;

const StoredSeatsSchema = z.record(z.string(), SeatRefusalSchema);

export const claudeSeatsDocument = defineDocument({ root: "auth", path: "claude/seats.json", schema: SeatRefusalSchema, granularity: "record" });

export interface ClaudeSeatStore {
    // Every account whose organization has refused it, keyed by account id.
    readonly read: () => Promise<Record<string, SeatRefusal>>;
    readonly refuse: (id: string, reason: string) => Promise<void>;
    // Three callers: a turn answered on the account, a person pressed to measure it again (offerSeatsAgain), or the
    // account was disconnected; else a leftover entry orphans.
    readonly clear: (id: string) => Promise<void>;
}

export const fileClaudeSeatStore = (path: string, logger: Logger): ClaudeSeatStore => {
    const file = jsonFile<Record<string, SeatRefusal>>(path, {
        parse: (raw) => StoredSeatsSchema.safeParse(raw).data,
        fallback: () => ({}),
        document: claudeSeatsDocument,
    });
    return {
        read: file.read,
        // Idempotent: a second refusal on an already-refused account rewrites nothing, keeping the first timestamp.
        // Logged outside the change function, since only the transition, not a repeat, is worth a log line.
        refuse: async (id, reason) => {
            let refused = false;
            await file.update((current) => {
                if (current[id] !== undefined) {
                    return current;
                }
                refused = true;
                return { ...current, [id]: { at: Date.now(), reason } };
            });
            if (refused) {
                logger.warn({ account: id, reason }, "claude account cannot serve Claude Code, taking it out of the rotation");
            }
        },
        clear: async (id) => {
            let cleared = false;
            await file.update((current) => {
                if (current[id] === undefined) {
                    return current;
                }
                cleared = true;
                const { [id]: _restored, ...rest } = current;
                return rest;
            });
            if (cleared) {
                logger.info({ account: id }, "claude account is back in the rotation");
            }
        },
    };
};

type SeatPress = Pick<Services, "accountUsage" | "claudeSeats" | "claudeStore" | "providerRefusals"> & { readonly logger: Pick<Logger, "info" | "warn"> };

/**
 * A person pressed to measure every account again at `pressedAt`, often because an admin just gave access back: each
 * account an organisation had switched off is offered to turns again, as the same press offers a model a plan lacked
 * (usage.routes.ts forgetOffPlan). Costs no request of its own. A usage read is no proof of a seat, so an account still
 * switched off is refused on its next turn, which spends nothing, and marked again. Only where the press's own read of
 * the account landed: one refused, often in the organisation's own words, leaves the mark. Never rejects: marks that
 * cannot be read or lifted stand, and the press still measured.
 */
export const offerSeatsAgain = async (services: SeatPress, pressedAt: number): Promise<void> => {
    try {
        const [accounts, usage, seats, onFile] = await Promise.all([
            services.claudeStore.list(),
            services.accountUsage.read(),
            services.claudeSeats.read(),
            services.providerRefusals.onFile(),
        ]);
        // A seat refusal on file covers the account it names, or every account where it names none.
        const covers = (id: string, refusal: { readonly kind: string; readonly account?: string | undefined }): boolean =>
            refusal.kind === "entitlement" && (refusal.account ?? id) === id;
        const offered = accounts
            .map((account) => account.id)
            .filter((id) => (usage[id]?.measuredAt ?? 0) >= pressedAt && (seats[id] !== undefined || (onFile["claude"] ?? []).some((refusal) => covers(id, refusal))));
        await Promise.all(offered.flatMap((id) => [services.claudeSeats.clear(id), services.providerRefusals.drop("claude", (refusal) => covers(id, refusal))]));
        if (offered.length > 0) {
            services.logger.info({ accounts: offered }, "re-measure: accounts an organisation had switched off are offered again; one still off is refused on its next turn and marked again");
        }
    } catch (error) {
        services.logger.warn({ err: error }, "re-measure: the accounts an organisation switched off could not be offered again");
    }
};
