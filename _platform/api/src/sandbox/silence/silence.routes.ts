import { apiContract } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { implement, ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { z } from "zod";
import type { Config } from "../../config.js";
import type { OrpcContext } from "../../context.js";
import { encryptSecret } from "../../crypto.js";
import { requireUser } from "../../guards.js";
import { ingressServer, withToken } from "../../ingress.js";
import { provesReportKey } from "../host-report.js";
import { COMPUTER_GOING, goingOf, replacesGoing, type StoredGoing } from "./going.js";
import { SILENCE_TAG, tagOf } from "./silence-words.js";

/* THE WAYS IN of a sandbox's last word and of the browsers it lends (api-contract silence-schemas.ts), and the words of a
 * message for an app whose push carries none. */

const GOING = { id: true, goingAt: true, goingWhy: true } as const;

export const silenceHttpRoutes = ({ config, prisma }: { readonly config: Config; readonly prisma: PrismaClient }): Hono => {
    const app = new Hono();
    const ingress = ingressServer(app);

    const note = async (row: { readonly id: string; readonly goingAt: Date | null; readonly goingWhy: string | null }, why: StoredGoing): Promise<void> => {
        const now = new Date();
        if (replacesGoing(goingOf(row), why, now)) {
            await prisma.sandbox.update({ where: { id: row.id }, data: { goingAt: now, goingWhy: why } });
        }
    };

    ingress(
        `sandboxGoing`,
        withToken(async (_c, kit, token) => {
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `malformed last word`);
            }
            const sandbox = await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: GOING });
            if (sandbox === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            await note(sandbox, body.why);
            return kit.answer({ ok: true });
        }),
    );

    ingress(
        `pushLoans`,
        withToken(async (_c, kit, token) => {
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `malformed browsers`);
            }
            const sandbox = await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true } });
            if (sandbox === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            if (body.channels.length === 0) {
                await prisma.sandboxPushLoan.deleteMany({ where: { sandboxId: sandbox.id } });
            } else {
                const sealed = encryptSecret(config, JSON.stringify({ channels: body.channels }));
                await prisma.sandboxPushLoan.upsert({ where: { sandboxId: sandbox.id }, create: { sandboxId: sandbox.id, sealed }, update: { sealed } });
            }
            return kit.answer({ ok: true });
        }),
    );

    // Each ask is checked against its own sandbox's key, and one that fails is passed over without a word, as a wakes ask is.
    ingress(`hostGoing`, async (c, kit) => {
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `malformed last word`);
        }
        const keyOf = new Map(body.asks.map((ask) => [ask.sandbox, ask.key]));
        const rows = await prisma.sandbox.findMany({
            where: { tunnelId: { in: [...keyOf.keys()] }, removedAt: null, hosted: null },
            select: { ...GOING, tunnelId: true, token: true },
        });
        for (const row of rows) {
            if (provesReportKey(config, row.token, keyOf.get(row.tunnelId))) {
                await note(row, COMPUTER_GOING[body.why]);
            }
        }
        return c.body(null, 204);
    });

    return app;
};

// What a tell left on its rows (silence-sweep.ts).
const StoredWordsSchema = z.object({ title: z.string(), body: z.string(), path: z.string(), quiet: z.boolean() });

const os = implement(apiContract).$context<OrpcContext>();

export const silenceRoutes = {
    silenceNotice: os.sandbox.silenceNotice.handler(async ({ context, input }) => {
        const user = requireUser(context);
        const tellId = input.tag.startsWith(SILENCE_TAG) ? input.tag.slice(SILENCE_TAG.length) : undefined;
        const silence =
            tellId === undefined ? null : await context.prisma.sandboxSilence.findFirst({ where: { tellId, sandbox: { ownerId: user.id } }, select: { words: true } });
        const words = StoredWordsSchema.safeParse(silence?.words);
        if (!words.success) {
            throw new ORPCError(`NOT_FOUND`, { message: `no message was sent under that tag` });
        }
        const { title, body, path, quiet } = words.data;
        return { title, body, url: path, quiet };
    }),
};

// The silence its owner was told of and that lasts, as the owner's summary carries it.
export const TOLD_SILENCE = {
    where: { toldAt: { not: null }, backAt: null },
    orderBy: { since: `desc` },
    take: 1,
    select: { since: true, toldAt: true, tellId: true, words: true },
} as const;

export const silenceSummaryOf = (silences: readonly { since: Date; toldAt: Date | null; tellId: string | null; words: unknown }[] | undefined) => {
    const [silence] = silences ?? [];
    const words = StoredWordsSchema.safeParse(silence?.words);
    return silence?.toldAt == null || silence.tellId === null || !words.success
        ? null
        : {
              since: silence.since.toISOString(),
              toldAt: silence.toldAt.toISOString(),
              tag: tagOf(silence.tellId),
              title: words.data.title,
              body: words.data.body,
          };
};
