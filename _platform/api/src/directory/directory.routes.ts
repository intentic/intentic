import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { ingressServer } from "../ingress.js";
import { announcedOf, announceRefusal, keepCard, staleCardError } from "./directory-announce.js";
import { listedDirectoryRoutes } from "./listed.routes.js";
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
 * The connect token is the only word on who is announcing or asking, but for a sandbox whose home is another platform,
 * which its owner attached here and pinned to its identity on its signed consent (listed-identity.ts): its card and
 * identity document are the whole word (`/directory/listed/…`), held to the pinned key, the row's address and the
 * document's own rotation. Nothing is spent or written for one of those until they check out. (2026-12-14) */

type DirectoryEnv = { Variables: { logger: Logger } };
export type DirectoryIngress = ReturnType<typeof ingressServer<DirectoryEnv>>;
export type DirectoryBodyLimit = MiddlewareHandler<DirectoryEnv>;

// Calls per sandbox per hour: a daemon re-announces its card when it changes and well before it lapses, and searches
// when a person or an agent looks; these leave room for both and cap a loop.
export const DIRECTORY_ANNOUNCES_PER_HOUR = 30;
const DIRECTORY_SEARCHES_PER_HOUR = 120;
// A listed sandbox withdraws once, and again only when an answer was lost.
const LISTED_WITHDRAWS_PER_HOUR = 10;
// Each call's hourly cap per sandbox, and what the refusal says it did that often.
const ALLOWANCES = {
    announce: [DIRECTORY_ANNOUNCES_PER_HOUR, `announced its directory card`],
    search: [DIRECTORY_SEARCHES_PER_HOUR, `searched the directory`],
    withdraw: [LISTED_WITHDRAWS_PER_HOUR, `withdrawn its directory card`],
} as const;
export type DirectoryAllowance = keyof typeof ALLOWANCES;
// An identity document is up to 160 KiB (S2S_IDENTITY_V2_MAX_BYTES) and a card a few KiB: an announce fits in this.
const DIRECTORY_BODY_LIMIT_BYTES = 256 * 1024;

export interface DirectoryDeps {
    readonly prisma: PrismaClient;
    // This platform's api origin (API_URL), which a listed sandbox's withdrawal must name.
    readonly platform: string;
    // The per-sandbox hourly counts; the sign-in codes' table unless a suite passes its own.
    readonly allowances?: CodeAllowances;
    readonly now?: () => Date;
}

export const directoryHttpRoutes = ({ prisma, platform, allowances = prismaCodeAllowances(prisma), now = () => new Date() }: DirectoryDeps) => {
    const app = new Hono<DirectoryEnv>();
    const ingress = ingressServer(app, `/directory`);
    const limit = bodyLimit({ maxSize: DIRECTORY_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: `request body too large` }, 413) });

    // 404, not 401, for an unknown token, as every sandbox door answers.
    const callerOf = async (token: string | undefined) =>
        token === undefined
            ? null
            : await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, ownerId: true, tunnelId: true, daemonUrl: true } });
    // Why this call is one too many this hour, or undefined while the sandbox has calls left.
    const spent = async (route: DirectoryAllowance, sandboxId: string): Promise<string | undefined> => {
        const [max, what] = ALLOWANCES[route];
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
            const over = await spent(`announce`, caller.id);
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
                return kit.refuse(409, staleCardError(kept.stale, body.card.seq));
            }
            const { row } = kept;
            c.get(`logger`).info({ sandboxId: caller.id, seq: row.seq, hidden: row.hiddenAt !== null }, `directory card announced`);
            return kit.answer(announcedOf(row));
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
            const over = await spent(`search`, caller.id);
            if (over !== undefined) {
                return kit.refuse(429, over);
            }
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the search does not read: a query of 200 characters at most, a keyword, a language tag, an offer and a limit of 1 to 50`);
            }
            return kit.answer({ entries: await searchDirectory(prisma, caller, body, now()) });
        },
        limit,
    );

    // A sandbox whose home is another platform, pinned here: its card and document are its word (listed.routes.ts).
    listedDirectoryRoutes({ ingress, limit, prisma, platform, now, spent });

    return app;
};
