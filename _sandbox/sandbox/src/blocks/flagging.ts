import { distinctParameters, type InputParameter, type ParameterRef, sameParameter, serviceOf } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block, BlockAdd, FlagKind } from "@intentic/sandbox-contract/schemas/blocks";
import { opt } from "../opt.js";
import { authorOf, type BlockCaller, BlockRefused } from "./block-callers.js";
import { agentBlockEnds, agentRefusal, DAY_MS, floodedBy, NEWCOMERS, standingOn, stands, trialRefusal } from "./block-rules.js";
import type { InputRecord } from "./inputs-store.js";
import type { Standing } from "./standing-blocks.js";

/* MAKING A BLOCK (2026-12-24): an agent's flag, held to what the sandbox recorded and to the rules of block-rules.ts, or a
   person's own, held to neither. Enough flags at once also stop everybody new on that service. */

export interface Flag {
    readonly all: readonly ParameterRef[];
    readonly kind: FlagKind;
    readonly why: string;
}

/** What came of a flag: the block, whether it stood already, and what the sandbox ended because of it. */
export interface Flagged {
    readonly block: Block;
    readonly standing: boolean;
    readonly stoppedAgents: number;
    readonly newcomers: Block | undefined;
}

export interface Flagging {
    readonly flag: (caller: BlockCaller, flag: Flag) => Promise<Flagged>;
    readonly add: (caller: BlockCaller, add: BlockAdd) => Promise<Block>;
}

const untrusted = ({ trusted: _trusted, ...parameter }: InputParameter): Omit<InputParameter, "trusted"> => parameter;

// The values as this sandbox recorded them; a person may also name one it never saw.
const recorded = (caller: BlockCaller, refs: readonly ParameterRef[], from: readonly InputRecord[]): InputParameter[] =>
    refs.map((ref) => {
        const carrying = from.flatMap(({ parameters, others }) => [...parameters, ...(others ?? [])]).filter((parameter) => sameParameter(parameter, ref));
        const found = carrying.at(-1);
        if (found !== undefined) {
            return found;
        }
        if (caller.kind === "agent") {
            const where = caller.outside ? "on what this conversation was given" : "on anything that arrived in the last 30 days";
            throw new BlockRefused("missing", `No input came in as ${ref.name}=${ref.value} ${where}. \`blocks input\` lists what did.`);
        }
        return { ...ref, what: ref.name, size: "one" };
    });

export const flagging = ({ inputs, logger, newcomersStopped, now, newId, serially, remembered, save, known, takenUp, settle }: Standing): Flagging => {
    const newcomersBlock = async (all: readonly InputParameter[]): Promise<Block | undefined> => {
        const services = new Set(all.filter(({ size }) => size === "one").map(({ name }) => serviceOf(name)));
        for (const service of services) {
            const blocks = await remembered();
            const at = now();
            if (blocks.some((block) => block.newcomers?.service === service && stands(block, at)) || !floodedBy(blocks, inputs.all(), inputs.firstSeen, service, at)) {
                continue;
            }
            const block: Block = {
                id: newId(),
                all: [],
                newcomers: { service, since: at - NEWCOMERS.withinMs },
                kind: "newcomers",
                why: `${NEWCOMERS.flagged} new senders flagged within an hour.`,
                by: { kind: "sandbox" },
                at,
                endsAt: at + NEWCOMERS.lastsMs,
            };
            await save((current) => [...current, block]);
            logger.warn({ block: block.id, service }, "blocks: many new senders flagged at once, newcomers start no agent for a day");
            newcomersStopped(block, service);
            await settle(block, undefined);
            return block;
        }
        return undefined;
    };

    const byAgent = async (caller: Extract<BlockCaller, { kind: "agent" }>, flag: Flag): Promise<Flagged> => {
        const from = caller.outside ? inputs.ofConversation(caller.conversationId) : inputs.all();
        const all = distinctParameters(recorded(caller, flag.all, from));
        const asked = await Promise.all(all.map(async (parameter) => ({ ...parameter, ...opt("trusted", await known(parameter)) })));
        const blocks = await remembered();
        const at = now();
        const refusal = agentRefusal(asked, blocks, at) ?? (asked.some(({ size }) => size === "one") ? undefined : trialRefusal(asked, inputs.all().filter(({ conversations }) => !conversations.includes(caller.conversationId)), takenUp));
        if (refusal !== undefined) {
            throw new BlockRefused("refused", refusal);
        }
        const held = standingOn(blocks, all, at);
        if (held !== undefined) {
            return { block: held, standing: true, stoppedAgents: 0, newcomers: undefined };
        }
        const on = inputs.ofConversation(caller.conversationId).findLast(({ parameters, others }) => all.some((one) => [...parameters, ...(others ?? [])].some((carried) => sameParameter(one, carried))));
        const block: Block = {
            id: newId(),
            all: all.map(untrusted),
            kind: flag.kind,
            why: flag.why,
            ...opt("on", on === undefined ? undefined : { title: on.title, ...opt("url", on.url) }),
            by: authorOf(caller),
            at,
            ...opt("endsAt", agentBlockEnds(all, blocks, at)),
        };
        await save((current) => [...current, block]);
        logger.info({ block: block.id, on: all.map(({ name }) => name), conversationId: caller.conversationId, kind: block.kind }, "blocks: an agent flagged a sender");
        const stoppedAgents = await settle(block, caller.conversationId);
        return { block, standing: false, stoppedAgents, newcomers: await newcomersBlock(all) };
    };

    const byPerson = async (caller: BlockCaller, { all: refs, kind, why, days }: BlockAdd): Promise<Block> => {
        const all = distinctParameters(recorded(caller, refs, inputs.all()));
        const at = now();
        const endsAt = days === undefined ? undefined : at + days * DAY_MS;
        const held = standingOn(await remembered(), all, at);
        const { endsAt: _before, ...kept } = held ?? { id: newId(), at };
        const block: Block = { ...kept, all: all.map(untrusted), kind, why, by: authorOf(caller), ...opt("endsAt", endsAt) };
        await save((current) => [...current.filter(({ id }) => id !== block.id), block]);
        await settle(block, undefined);
        return block;
    };

    return {
        flag: (caller, flag) =>
            serially(async () => {
                await inputs.ready();
                return caller.kind === "agent" ? byAgent(caller, flag) : { block: await byPerson(caller, { ...flag, all: [...flag.all] }), standing: false, stoppedAgents: 0, newcomers: undefined };
            }),
        add: (caller, add) =>
            serially(async () => {
                await inputs.ready();
                return caller.kind === "agent" ? (await byAgent(caller, add)).block : byPerson(caller, add);
            }),
    };
};
