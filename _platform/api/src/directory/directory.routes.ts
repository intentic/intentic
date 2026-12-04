import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { ingressServer } from "../ingress.js";
import { announceRefusal, keepCard } from "./directory-announce.js";
import { searchDirectory } from "./directory-search.js";
import { prismaCodeAllowances, type CodeAllowances } from "../sign-in.js";
import { takeHourlyAllowance } from "./hourly-allowance.js";

/* THE PLATFORM'S DIRECTORY: a directory, not an authority. A listed sandbox announces its signed card with the identity
 * document it is signed under; the platform keeps the card once it verifies against that document and the document is
 * this sandbox's own (its id, its host as the platform knows it), and answers searches with it. It never writes, alters
 * or signs a card and never fetches from a sandbox: every reader checks each card again at the card's own address. It
 * may hide one (admin directoryHide), which a re-announce keeps. (2026-12-01) Gossip, every sandbox indexing others'
 * cards, was rejected for now: a hosted sandbox is reached through the platform's edge anyway, one index searches
 * better than several, and abuse needs someone to answer for it. A directory the platform vouched for was rejected too:
 * a self-signed card each reader checks costs one signature.
 *
 * The connect token is the only word on who is announcing or asking. */

type DirectoryEnv = { Variables: { logger: Logger } };

// Calls per sandbox per hour: a daemon re-announces its card when it changes and well before it lapses, and searches
// when a person or an agent looks; these leave room for both and cap a loop.
export const DIRECTORY_ANNOUNCES_PER_HOUR = 30;
const DIRECTORY_SEARCHES_PER_HOUR = 120;
// An identity document is up to 160 KiB (S2S_IDENTITY_V2_MAX_BYTES) and a card a few KiB: an announce fits in this.
const DIRECTORY_BODY_LIMIT_BYTES = 256 * 1024;

export interface DirectoryDeps {
    readonly prisma: PrismaClient;
    // The per-sandbox hourly counts; the sign-in codes' table unless a suite passes its own.
    readonly allowances?: CodeAllowances;
    readonly now?: () => Date;
}

export const directoryHttpRoutes = ({ prisma, allowances = prismaCodeAllowances(prisma), now = () => new Date() }: DirectoryDeps) => {
    const app = new Hono<DirectoryEnv>();
    const ingress = ingressServer(app, `/directory`);
    const limit = bodyLimit({ maxSize: DIRECTORY_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: `request body too large` }, 413) });

    // 404, not 401, for an unknown token, as every sandbox door answers.
    const callerOf = async (token: string | undefined) =>
        token === undefined
            ? null
            : await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, tunnelId: true, daemonUrl: true } });
    // Why this call is one too many this hour, or undefined while the sandbox has calls left.
    const spent = async (route: `announce` | `search`, sandboxId: string, max: number, what: string): Promise<string | undefined> => {
        const allowance = await takeHourlyAllowance(allowances, `directory-${route}:${sandboxId}`, max, now());
        return allowance.allowed ? undefined : `this sandbox has ${what} ${max} times in the last hour; try again after ${allowance.retryAt.toISOString()}`;
    };

    ingress(
        `directoryAnnounce`,
        async (c, kit) => {
            const caller = await callerOf(kit.connectToken);
            if (caller === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            const over = await spent(`announce`, caller.id, DIRECTORY_ANNOUNCES_PER_HOUR, `announced its directory card`);
            if (over !== undefined) {
                return kit.refuse(429, over);
            }
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the announce does not read as a directory card and an s2s/2 identity document`);
            }
            const refusal = announceRefusal(caller, body, now().getTime());
            if (refusal !== undefined) {
                return kit.refuse(refusal.status, refusal.error);
            }
            const kept = await keepCard(prisma, caller.id, body.card);
            if (`stale` in kept) {
                const held = kept.stale;
                return kit.refuse(409, `stale card: the directory holds card ${held} and this one is ${body.card.seq}; sign one numbered ${held} or higher`);
            }
            const { row } = kept;
            c.get(`logger`).info({ sandboxId: caller.id, seq: row.seq, hidden: row.hiddenAt !== null }, `directory card announced`);
            return kit.answer({ state: row.hiddenAt === null ? `listed` : `hidden`, seq: row.seq, validUntil: row.validUntil.getTime() });
        },
        limit,
    );

    ingress(
        `directoryWithdraw`,
        async (_c, kit) => {
            const caller = await callerOf(kit.connectToken);
            if (caller === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            await prisma.directoryListing.deleteMany({ where: { sandboxId: caller.id } });
            return kit.answer({ ok: true });
        },
        limit,
    );

    ingress(
        `directorySearch`,
        async (_c, kit) => {
            const caller = await callerOf(kit.connectToken);
            if (caller === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            const over = await spent(`search`, caller.id, DIRECTORY_SEARCHES_PER_HOUR, `searched the directory`);
            if (over !== undefined) {
                return kit.refuse(429, over);
            }
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the search does not read: a query of 200 characters at most, a keyword, a language tag, an offer and a limit of 1 to 50`);
            }
            return kit.answer({ entries: await searchDirectory(prisma, caller.id, body, now()) });
        },
        limit,
    );

    return app;
};
