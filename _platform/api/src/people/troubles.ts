import type { AdminAttentionItem } from "@intentic/api-contract";
import { type SandboxTrouble, UNCODED } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { failureTraitsOf, type FailureWhose, failureWhoseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { OperatorFault } from "../admin/operator-problems.js";
import { DAY_MS } from "../durations.js";
import { people, tally, when } from "./people-words.js";

/* WHAT WENT WRONG FOR SOMEBODY, TOLD TO THE PEOPLE WHO RUN THE PLATFORM (2027-01-01). Until then a turn that failed was a
 * number in that sandbox's daily summary: failures nothing had named hit 17 people in eight weeks and nobody was told.
 *
 * One person is enough. With a few dozen people active in a week a threshold would only hide them, and a count of failures
 * follows whoever fails most (three people made 417 of one fortnight's 480). So problems are counted in people:
 *   - one of OURS (failure-codes.ts `whose`) stands from its first report until a day has passed without it. It is urgent,
 *     so the Inbox puts an agent on it;
 *   - a provider's, or the person's own, stands only once the person has gone a day without getting past it, which says the
 *     way out we offer did not work. Most are over in minutes and are kept without a word. */

export type HeldTrouble = Omit<SandboxTrouble, "firstAt" | "lastAt" | "pastAt"> & { readonly firstAt: Date; readonly lastAt: Date; readonly pastAt: Date | null };

export const keepTroubles = async (prisma: PrismaClient, sandbox: { readonly id: string; readonly ownerId: string }, troubles: readonly HeldTrouble[]): Promise<void> => {
    for (const { id, words, provider, runtime, ...rest } of troubles) {
        const said = { ...rest, ownerId: sandbox.ownerId, words: words ?? null, provider: provider ?? null, runtime: runtime ?? null };
        await prisma.trouble.upsert({
            where: { sandboxId_id: { sandboxId: sandbox.id, id } },
            create: { sandboxId: sandbox.id, id, ...said },
            update: said,
        });
    }
};

const OURS_STANDS_MS = DAY_MS;
// How long somebody has to get past a problem that is not ours. A spent allowance can take a week to open again.
const PAST_WITHIN_MS = DAY_MS;
const ALLOWANCE_WITHIN_MS = 8 * DAY_MS;
// How long somebody who did not get past one stays on the list.
const STUCK_STANDS_MS = 3 * DAY_MS;
const LOOK_BACK_MS = ALLOWANCE_WITHIN_MS + STUCK_STANDS_MS;

interface TroubleRow {
    readonly ownerId: string;
    readonly owner: { readonly email: string };
    readonly kind: string;
    readonly code: string;
    readonly words: string | null;
    readonly version: string;
    readonly provider: string | null;
    readonly runtime: string | null;
    readonly count: number;
    readonly lastAt: Date;
    readonly pastAt: Date | null;
}

export interface TroubleGroup {
    readonly key: string;
    readonly kind: string;
    readonly code: string;
    readonly words: string | null;
    readonly ours: boolean;
    readonly rows: readonly TroubleRow[];
}

// A daemon killed for want of memory ran out of the room its computer gave it.
const MEMORY = `memory`;
const whoseIs = ({ kind, code }: Pick<TroubleRow, "kind" | "code">): FailureWhose => {
    if (kind === `turn`) {
        return failureWhoseOf(code === UNCODED ? undefined : code);
    }
    return kind === `crash` && code === MEMORY ? `theirs` : `ours`;
};

const standsNow = (row: TroubleRow, ours: boolean, now: number): boolean => {
    const ago = now - row.lastAt.getTime();
    if (ours) {
        return ago < OURS_STANDS_MS;
    }
    const within = failureTraitsOf(row.code)?.course === `limit` ? ALLOWANCE_WITHIN_MS : PAST_WITHIN_MS;
    return row.pastAt === null && ago >= within && ago < within + STUCK_STANDS_MS;
};

// A failure nothing coded is told apart by its words.
const keyOf = ({ kind, code, words }: TroubleRow): string => (code === UNCODED ? `${kind}:${code}:${sha256Hex(words ?? ``).slice(0, 8)}` : `${kind}:${code}`);

/** The problems standing now, each with everybody it hit, the team's own accounts left out. */
export const troublesStanding = async (prisma: PrismaClient, internal: (email: string) => boolean, now: number): Promise<TroubleGroup[]> => {
    const rows: TroubleRow[] = await prisma.trouble.findMany({
        where: { lastAt: { gt: new Date(now - LOOK_BACK_MS) } },
        orderBy: { lastAt: `desc` },
        select: {
            ownerId: true,
            owner: { select: { email: true } },
            kind: true,
            code: true,
            words: true,
            version: true,
            provider: true,
            runtime: true,
            count: true,
            lastAt: true,
            pastAt: true,
        },
    });
    const standing = rows.filter((row) => !internal(row.owner.email) && standsNow(row, whoseIs(row) === `ours`, now));
    return [...Map.groupBy(standing, keyOf)].map(([key, all]) => {
        const { kind, code, words } = all[0]!;
        return { key, kind, code, words, ours: whoseIs(all[0]!) === `ours`, rows: all };
    });
};

const howMany = ({ rows }: TroubleGroup): number => new Set(rows.map((row) => row.ownerId)).size;

const titleOf = (group: TroubleGroup): string => {
    const who = people(howMany(group));
    const { kind, code, words } = group;
    if (!group.ours) {
        return `${who} ${kind === `crash` ? `ran out of memory` : `stopped at ${code}`} and did not get past it`;
    }
    const why = code !== UNCODED ? `: ${code}` : words === null ? `, for a reason nothing names` : `: “${words}”`;
    const what: Record<string, string> = { turn: `had a turn fail`, land: `had finished work fail to land`, crash: `had the sandbox go down` };
    return `${who} ${what[kind] ?? `hit a problem (${kind})`}${why}`;
};

// The same in two pieces, for a list: what failed, then how and for how many.
const SUBJECTS: Readonly<Record<string, string>> = { turn: `Turns`, land: `Landing work`, crash: `Sandboxes` };
const shortOf = (group: TroubleGroup): { readonly subject: string; readonly state: string } => {
    const { kind, code, ours } = group;
    const how = kind === `crash` && !ours ? `out of memory` : code === UNCODED ? `failing` : code;
    return { subject: SUBJECTS[kind] ?? kind, state: `${how} for ${people(howMany(group))}` };
};

const detailOf = ({ kind, code, rows }: TroubleGroup): string => {
    const named = (values: readonly (string | null)[]): string => tally(values.filter((value) => value !== null));
    const [providers, runtimes] = [named(rows.map((row) => row.provider)), named(rows.map((row) => row.runtime))];
    const count = rows.reduce((sum, row) => sum + row.count, 0);
    return [
        `${count === 1 ? `Once` : `${count} times`}, last at ${when(rows[0]!.lastAt)}.`,
        `Sandbox version: ${tally(rows.map((row) => row.version))}.`,
        ...(providers === `` ? [] : [`Provider: ${providers}.`]),
        ...(runtimes === `` ? [] : [`Runtime: ${runtimes}.`]),
        ...(kind === `turn` ? [`In product analytics it is turn_failed with the code ${code}.`] : []),
        `Who it was is in the Platform admin panel.`,
    ].join(` `);
};

/** The standing problems as anybody may read them: how many people, and none of who. */
export const troubleFaults = (groups: readonly TroubleGroup[]): OperatorFault[] =>
    groups.map((group) => ({ key: group.key, severity: group.ours ? `danger` : `warning`, title: titleOf(group), ...shortOf(group), detail: detailOf(group) }));

/** The same for the admin panel, which may say who. */
export const troubleAttention = (groups: readonly TroubleGroup[]): AdminAttentionItem[] =>
    groups.map((group) => ({
        kind: `people-troubled`,
        severity: group.ours ? `danger` : `warning`,
        title: titleOf(group),
        detail: `${tally(group.rows.map((row) => row.owner.email), 20)}. ${group.rows.length === 1 ? `` : `Latest `}${when(group.rows[0]!.lastAt)}, version ${tally(group.rows.map((row) => row.version))}.`,
        at: group.rows[0]!.lastAt.toISOString(),
    }));
