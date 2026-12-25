import { z } from "zod";
import { REPAIR_SYSTEM_PROMPT, REPAIR_TOOL_NAMES } from "./repair-tools.js";

const toolCallSchema = z.object({
    id: z.string().min(1).max(128),
    name: z.enum(REPAIR_TOOL_NAMES, { error: `unknown repair tool` }),
    arguments: z.string().max(16_000),
});

const turnMessageSchema = z
    .object({
        role: z.enum([`user`, `assistant`, `tool`]),
        content: z.string().max(16_000).optional(),
        name: z.string().max(128).optional(),
        toolCallId: z.string().max(128).optional(),
        toolCalls: z.array(toolCallSchema).max(16).optional(),
    })
    .refine((message) => message.role !== `tool` || (message.toolCallId ?? ``) !== ``, { error: `tool messages need toolCallId`, path: [`toolCallId`] });

const contextSchema = z.object({
    // The desktop app's own rule for a slug (`setup_link::is_slug`): it is written into the prompt below.
    slug: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/u, { error: `invalid sandbox slug` }).optional(),
    from: z.enum([`recovery`, `setup`, `tray`, `link`, `agents`]).optional(),
    reason: z.string().max(300).optional(),
});

export const repairTurnBodySchema = z
    .object({
        messages: z.array(turnMessageSchema).max(60).optional(),
        context: contextSchema.optional(),
    })
    .refine((body) => (body.messages ?? []).reduce((total, message) => total + (message.content ?? ``).length, 0) <= 100_000, {
        error: `conversation too large`,
        path: [`messages`],
    });

export type RepairTurnBody = z.infer<typeof repairTurnBodySchema>;

export const asOpenAiMessages = (body: RepairTurnBody): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = [{ role: `system`, content: REPAIR_SYSTEM_PROMPT }];
    const ctx = body.context;
    if (ctx?.slug !== undefined || ctx?.reason !== undefined || ctx?.from !== undefined) {
        out.push({
            role: `system`,
            content: `The reader opened Repair from ${ctx.from ?? `unknown`}.${ctx.slug !== undefined ? ` Sandbox: ${ctx.slug}.` : ``}${ctx.reason !== undefined ? ` They saw: ${ctx.reason}` : ``}`,
        });
    }
    for (const message of body.messages ?? []) {
        if (message.role === `tool`) {
            out.push({
                role: `tool`,
                tool_call_id: message.toolCallId ?? `tool`,
                content: message.content ?? ``,
            });
            continue;
        }
        if (message.role === `assistant`) {
            const row: Record<string, unknown> = { role: `assistant`, content: message.content ?? `` };
            if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
                row[`tool_calls`] = message.toolCalls.map((call) => ({
                    id: call.id,
                    type: `function`,
                    function: { name: call.name, arguments: call.arguments },
                }));
            }
            out.push(row);
            continue;
        }
        out.push({ role: message.role, content: message.content ?? `` });
    }
    return out;
};
