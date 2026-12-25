import { GOOGLE_REQUIRED_REASON } from "@intentic/api-contract";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { PrismaClient } from "@intentic/prisma";
import type { Auth } from "../auth.js";
import { buildOrpcContext } from "../context.js";
import type { Config } from "../config.js";
import { freeLaneOpen } from "../sandbox/hosted/abuse/free-lane.js";
import { googleCompatible, signedToolCalls } from "./repair-signatures.js";
import { REPAIR_TOOL_DEFINITIONS } from "./repair-tools.js";
import { asOpenAiMessages, type RepairTurnBody, repairTurnBodySchema } from "./repair-turn-schema.js";
import { callRepairModel, type Fetcher, poolRefused, repairKeys, repairModels } from "./repair-upstream.js";
import { refundRepairTurn, repairStatus, spendRepairTurn } from "./repair-usage.js";

export interface RepairDeps {
    readonly config: Config;
    readonly prisma: PrismaClient;
    readonly auth: Auth;
    readonly fetchFn?: Fetcher;
}

export const repairEnabled = (config: Config): boolean => repairKeys(config).length > 0;

const parseAssistant = (
    text: string,
): { content: string; toolCalls: { id: string; name: string; arguments: string }[] } | undefined => {
    try {
        const parsed = JSON.parse(text) as {
            choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
        };
        const message = parsed.choices?.[0]?.message;
        if (message === undefined) {
            return undefined;
        }
        const toolCalls =
            message.tool_calls?.map((call) => ({
                id: call.id,
                name: call.function.name,
                arguments: call.function.arguments,
            })) ?? [];
        return { content: message.content ?? ``, toolCalls };
    } catch {
        // allow(silent-catch): upstream JSON is untrusted; a bad body becomes a generic 502 below.
        return undefined;
    }
};

// The desktop app sends its history back without the thought signatures Google gave each tool call, which Google
// refuses at a turn's second step (repair-signatures.ts).
const upstreamMessages = (config: Config, body: RepairTurnBody): readonly unknown[] => {
    const messages = asOpenAiMessages(body);
    return googleCompatible(config.repair.baseUrl) ? (signedToolCalls(messages) ?? messages) : messages;
};

export const repairRoutes = ({ config, prisma, auth, fetchFn = fetch }: RepairDeps) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();

    app.post(`/turn`, async (c) => {
        if (!repairEnabled(config)) {
            return c.json({ error: `repair is not enabled on this platform` }, 404);
        }
        const context = await buildOrpcContext({ auth, prisma, config, logger: c.get(`logger`) }, c.req.raw.headers);
        const user = context.user;
        if (user === null) {
            return c.json({ error: `sign in to use Repair` }, 401);
        }
        // A free lane, like the free hosted machine: an account that signs in only by email reaches it once Google is linked to it.
        if (!(await freeLaneOpen(prisma, user.id))) {
            return c.json({ error: `Repair needs a Google sign-in linked to this account: link Google in Settings`, reason: GOOGLE_REQUIRED_REASON }, 403);
        }
        let rawBody: unknown;
        try {
            rawBody = await c.req.json();
        } catch {
            return c.json({ error: `invalid JSON body` }, 400);
        }
        const parsed = repairTurnBodySchema.safeParse(rawBody);
        if (!parsed.success) {
            return c.json({ error: `invalid repair turn`, issues: parsed.error.issues.map((issue) => issue.message) }, 400);
        }
        const body = parsed.data;
        const at = new Date();
        const spend = await spendRepairTurn(prisma, config, user.id, at);
        if (!spend.allowed) {
            return c.json(
                {
                    error: {
                        type: `repair_exhausted`,
                        message: `Repair allowance used for today (${spend.allowance} turns). Resets at ${spend.resetsAt}.`,
                    },
                    repair: { allowance: spend.allowance, remaining: 0, resetsAt: spend.resetsAt },
                },
                429,
            );
        }
        const messages = upstreamMessages(config, body);
        const response = await callRepairModel(fetchFn, {
            url: `${config.repair.baseUrl.replace(/\/+$/, ``)}/chat/completions`, // allow(route-literal): the provider's route, no page
            keys: repairKeys(config),
            models: repairModels(config),
            body: (model) => JSON.stringify({ model, messages, tools: REPAIR_TOOL_DEFINITIONS, max_tokens: config.repair.maxTokensPerTurn }),
        });
        // A turn that ends without an answer is given back.
        const unanswered = async (type: string, message: string) => {
            await refundRepairTurn(prisma, c.get(`logger`), user.id, at);
            return c.json({ error: { type, message } }, 502);
        };
        if (response === undefined || poolRefused(response.status)) {
            // allow(silent-catch): cancel is best-effort on a response every key refused.
            await response?.body?.cancel().catch(() => undefined);
            return unanswered(`repair_unavailable`, `Repair could not reach the model. Try again shortly.`);
        }
        // allow(silent-catch): an answer cut off on the way reads as one that does not parse, below.
        const raw = await response.text().catch(() => ``);
        if (!response.ok) {
            c.get(`logger`).warn({ status: response.status, bytes: raw.length }, `repair upstream error`); // never the body: it can quote diagnostics
            return unanswered(`repair_upstream`, `Repair could not reach the model. Try again shortly.`);
        }
        const assistant = parseAssistant(raw);
        if (assistant === undefined) {
            c.get(`logger`).warn({ bytes: raw.length }, `repair upstream answer was not parseable`);
            return unanswered(`repair_upstream`, `Repair could not read the model's answer. Try again shortly.`);
        }
        const status = await repairStatus(prisma, config, user.id, at);
        for (const cookie of context.sessionHeaders.getSetCookie()) {
            c.header(`set-cookie`, cookie, { append: true });
        }
        return c.json({ message: { role: `assistant`, ...assistant }, repair: status });
    });

    return app;
};
