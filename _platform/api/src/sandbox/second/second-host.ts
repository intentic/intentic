import { type ActiveHost, type HostSecondAsk, SECOND_FRESH_MS, SECOND_LEASE_MS, type SecondHost, type SecondStanding, type TakenOver, TakenOverSchema } from "@intentic/api-contract";
import { z } from "zod";
import { hostKey } from "../silence/silence-verdict.js";

/* THE COMPUTER NAMED TO TAKE A SANDBOX OVER, as its row holds it (Sandbox.secondHost), and what its asks do to that. Pure.
 * The computer itself says that it was named, under the sandbox's report key, which it has from the first one alone. */

const StoredSecondSchema = z.object({
    machineId: z.string().optional(),
    host: z.string(),
    os: z.string().optional(),
    env: z.string().optional(),
    // Epoch ms: when its owner named it, when it was last heard, and how old the backup is that it can restore.
    namedAt: z.number(),
    heardAt: z.number(),
    backupAt: z.number().optional(),
    problem: z.string().optional(),
    takingSince: z.number().optional(),
    failed: z.string().optional(),
});
export type StoredSecond = z.infer<typeof StoredSecondSchema>;

export const secondHostOf = (stored: unknown): StoredSecond | undefined => {
    const parsed = StoredSecondSchema.safeParse(stored);
    return parsed.success ? parsed.data : undefined;
};

// A restore of a large sandbox takes hours; one older than this ended without a word.
const TAKING_LIVES_MS = 12 * 60 * 60_000;
export const isTaking = ({ takingSince }: StoredSecond, nowMs: number): boolean => takingSince !== undefined && nowMs - takingSince < TAKING_LIVES_MS;

export const isHere = (second: StoredSecond, nowMs: number): boolean => nowMs - second.heardAt < SECOND_FRESH_MS;

// A press older than this is not carried out: whoever made it has done something else since, and the first computer may be
// back. Nothing takes over by itself, and hours after a press is by itself.
const PRESS_LIVES_MS = 15 * 60_000;
export const pressLives = (askedAt: Date | null, nowMs: number): askedAt is Date => askedAt !== null && nowMs - askedAt.getTime() < PRESS_LIVES_MS;

/** As the owner's summary shows it. */
export const secondSummaryOf = (stored: unknown, nowMs: number, askedAt: Date | null = null): SecondHost | null => {
    const second = secondHostOf(stored);
    if (second === undefined) {
        return null;
    }
    const { host, os, heardAt, backupAt, problem, takingSince, failed } = second;
    return {
        host,
        ...(os === undefined ? {} : { os }),
        heardAt: new Date(heardAt).toISOString(),
        here: isHere(second, nowMs),
        ...(backupAt === undefined ? {} : { backupAt: new Date(backupAt).toISOString() }),
        ...(problem === undefined ? {} : { problem }),
        ...(pressLives(askedAt, nowMs) ? { askedAt: askedAt.toISOString() } : {}),
        ...(takingSince === undefined || !isTaking(second, nowMs) ? {} : { takingSince: new Date(takingSince).toISOString() }),
        ...(failed === undefined ? {} : { failed }),
    };
};

const sameComputer = (left: { readonly machineId?: string | undefined; readonly host: string }, right: { readonly machineId?: string | undefined; readonly host: string }): boolean =>
    left.machineId !== undefined && right.machineId !== undefined ? left.machineId === right.machineId : hostKey(left.host) === hostKey(right.host);

/* What the row says once `next` runs the sandbox by a takeover: the named computer's own, with the backup it said it had,
 * and it is named no more. Any other computer's is a move, which leaves nothing to tell. */
export const afterTakeover = (
    second: StoredSecond | undefined,
    from: ActiveHost | null,
    next: ActiveHost,
    at: Date,
): { readonly named: boolean; readonly takenOver: TakenOver | null } =>
    second === undefined || !sameComputer(second, next) || (from !== null && sameComputer(from, next))
        ? { named: false, takenOver: null }
        : {
              named: true,
              takenOver: {
                  ...(from === null ? {} : { from: from.host }),
                  host: next.host,
                  at: at.toISOString(),
                  ...(second.backupAt === undefined ? {} : { backupAt: new Date(second.backupAt).toISOString() }),
              },
          };

/** Whether the copy that runs it announced within the lease (second-schemas.ts), so none may start elsewhere yet. */
export const spokeLately = (lastSeenAt: Date | null, now: number): boolean => lastSeenAt !== null && now - lastSeenAt.getTime() < SECOND_LEASE_MS;

/** As the row holds it, for its owner's summary and the message that it is back. */
export const takenOverOf = (stored: unknown): TakenOver | null => {
    const parsed = TakenOverSchema.safeParse(stored);
    return parsed.success ? parsed.data : null;
};

/** What an accepted announce says of it to a copy on another computer than the one named (daemon standby/second.ts). */
export const secondStandingOf = (row: { readonly secondHost: unknown; readonly secondDroppedAt: Date | null }, announcing: string | undefined): SecondStanding => {
    const second = secondHostOf(row.secondHost);
    return {
        ...(second === undefined || (announcing !== undefined && hostKey(second.host) === hostKey(announcing)) ? {} : { host: second.host }),
        ...(row.secondDroppedAt === null ? {} : { droppedAt: row.secondDroppedAt.getTime() }),
    };
};

export interface SecondRow {
    readonly second: StoredSecond | undefined;
    readonly droppedAt: Date | null;
    readonly active: ActiveHost | undefined;
}

/* What an ask comes to. `forget`: its owner took it back after naming it, named another since, or it runs the sandbox
 * itself by now. Else what the row holds of it from here on. */
export const heardSecond = (row: SecondRow, ask: HostSecondAsk, one: HostSecondAsk[`asks`][number], nowMs: number): StoredSecond | `forget` => {
    const droppedSince = row.droppedAt !== null && row.droppedAt.getTime() >= one.namedAt;
    const otherSince = row.second !== undefined && !sameComputer(row.second, ask) && row.second.namedAt > one.namedAt;
    if (droppedSince || otherSince || (row.active !== undefined && sameComputer(row.active, ask))) {
        return `forget`;
    }
    return {
        host: ask.host,
        ...(ask.machineId === undefined ? {} : { machineId: ask.machineId }),
        ...(ask.os === undefined ? {} : { os: ask.os }),
        ...(ask.env === undefined ? {} : { env: ask.env }),
        namedAt: one.namedAt,
        heardAt: nowMs,
        ...(one.backupAt === undefined ? {} : { backupAt: one.backupAt }),
        ...(one.problem === undefined ? {} : { problem: one.problem }),
        ...(one.takingSince === undefined ? {} : { takingSince: one.takingSince }),
        ...(one.failed === undefined ? {} : { failed: one.failed }),
    };
};

// It asks twice a minute; the row is written when something it says changed, and else this often.
const STAMP_EVERY_MS = 3 * 60_000;
export const isWorthWriting = (held: StoredSecond | undefined, next: StoredSecond): boolean =>
    held === undefined ||
    next.heardAt - held.heardAt >= STAMP_EVERY_MS ||
    held.namedAt !== next.namedAt ||
    held.backupAt !== next.backupAt ||
    held.problem !== next.problem ||
    held.takingSince !== next.takingSince ||
    held.failed !== next.failed ||
    !sameComputer(held, next);
