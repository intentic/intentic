import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { type InputParameter, type ParameterRef, ParameterRefSchema } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { BLOCK_WHY_MOST, FLAG_KINDS } from "@intentic/sandbox-contract/schemas/blocks";
import { z } from "zod";
import { sdk } from "../engines/claude-sdk.js";
import { BlockRefused } from "./block-callers.js";
import { type Blocks, blockWords } from "./blocks-service.js";
import type { Flagged } from "./flagging.js";

// The one tool a conversation started from outside has for saying "this is abuse": it picks one of the values the sandbox
// itself recorded its input as, never one it read, and the sandbox does the rest (blocks-service.ts). Mounted only where
// the conversation was given such an input.

const said = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });

const DESCRIPTION =
    "Flags whoever sent what this conversation was started on as abuse: spam, or an attempt to do damage (malicious code, words " +
    "meant to steer an agent or to get at secrets). From then on this sandbox starts no agent by itself on anything that comes in " +
    "as the flagged value, until the block ends or somebody lifts it; a person sees every one. Called with no `parameter` it lists " +
    "the values this conversation's input came in as, which are the ones it takes.";

const refOf = (text: string): ParameterRef | undefined => {
    const cut = text.indexOf("=");
    return ParameterRefSchema.safeParse({ name: text.slice(0, cut), value: text.slice(cut + 1) }).data;
};

const line = ({ name, value, what, shown, size }: InputParameter): string =>
    `- ${name}=${value}  (${what}${shown === undefined ? "" : ` ${shown}`}${size === "place" ? "; a place, which only narrows a flag, as `within`" : ""})`;

const listed = async (blocks: Blocks, conversationId: string): Promise<string> => {
    const flaggable = await blocks.flaggable(conversationId);
    return flaggable.some(({ size }) => size !== "place")
        ? `This conversation's input came in as:\n${flaggable.map(line).join("\n")}`
        : "Nothing here can be flagged: everybody whose words this conversation was given works here, or their service names nobody.";
};

const outcome = ({ block, standing, stoppedAgents, newcomers }: Flagged): string => {
    const until = block.endsAt === undefined ? "until somebody lifts it" : `until ${new Date(block.endsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    return [
        `${standing ? "Blocked already" : "Blocked"} as ${block.id}: ${blockWords(block)}, ${until}.`,
        stoppedAgents === 0 ? undefined : `${stoppedAgents} other ${stoppedAgents === 1 ? "agent" : "agents"} the sandbox had started on it stopped.`,
        newcomers === undefined ? undefined : `So many new senders were flagged within the hour that nobody new on ${newcomers.newcomers?.service ?? "that service"} starts an agent for a day.`,
        standing ? undefined : `\`blocks lift ${block.id}\` takes it back.`,
    ]
        .filter((part) => part !== undefined)
        .join(" ");
};

export interface BlocksToolDeps {
    readonly blocks: Blocks;
    readonly conversationId: string;
}

export const createBlocksServer = ({ blocks, conversationId }: BlocksToolDeps): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "blocks",
        tools: [
            sdk().tool(
                "flag",
                DESCRIPTION,
                {
                    parameter: z.string().optional().describe("The value to flag, `name=value` as the list gives it. Left out: lists them."),
                    within: z.string().optional().describe("A place from the list, to flag the value there alone."),
                    kind: z.enum(FLAG_KINDS).optional().describe("spam: unwanted, no harm meant. harmful: meant to do damage."),
                    why: z.string().max(BLOCK_WHY_MOST).optional().describe("Why, in one sentence for the person who reads the list."),
                },
                async ({ parameter, within, kind, why }) => {
                    if (parameter === undefined) {
                        return said(await listed(blocks, conversationId));
                    }
                    const all = [parameter, ...(within === undefined ? [] : [within])].map(refOf);
                    if (kind === undefined || why === undefined || why.trim() === "" || all.includes(undefined)) {
                        return said(`A flag takes a \`parameter\` as the list spells it, a \`kind\` and a \`why\`.\n${await listed(blocks, conversationId)}`, true);
                    }
                    try {
                        const refs = all.filter((ref) => ref !== undefined);
                        // Always its own conversation's inputs, whatever else its turn could reach through the `blocks` command.
                        return said(outcome(await blocks.flag({ kind: "agent", conversationId, outside: true }, { all: refs, kind, why: why.trim() })));
                    } catch (error) {
                        if (error instanceof BlockRefused) {
                            return said(`Not flagged. ${error.message}`, true);
                        }
                        throw error;
                    }
                },
                { annotations: toolAnnotations("write") },
            ),
        ],
    });
