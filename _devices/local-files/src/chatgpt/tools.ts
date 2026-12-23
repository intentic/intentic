import {
    CHATGPT_READ_FIELDS,
    CHATGPT_SEND_FIELDS,
    CHATGPT_TOOL_EFFECTS,
    CHATGPT_TOOL_NAMES,
    chatgptToolDescriptions,
} from "@intentic/ext-chatgpt/kit/chatgpt";
import { Refused, type SandboxTool } from "@intentic/host-agents";
import { textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { WEBEXT_CHATGPT_SEND_TOOL } from "@intentic/sandbox-contract/webext-links";
import { z } from "zod";
import { chatgptRead, chatgptSend, VOICE } from "./host.js";

// CHATGPT IN ONE CALL PER PROMPT, for the agents of the sandboxes this browser is paired with: the same two tools, words and
// inputs as the extension's (_devices/webext, kits/chatgpt/chatgpt-kit.ts), which are the kit's own.

const DESCRIPTIONS = chatgptToolDescriptions(VOICE);

export const CHATGPT_TOOLS: readonly SandboxTool[] = [
    {
        needs: [`read`, `act`],
        tool: tool({
            name: WEBEXT_CHATGPT_SEND_TOOL,
            description: DESCRIPTIONS.send,
            effect: CHATGPT_TOOL_EFFECTS.send,
            input: z.object({
                ...CHATGPT_SEND_FIELDS,
                tickets: z.array(z.string()).optional().describe("Leave this out: your sandbox adds it on the way."),
            }),
            run: async ({ prompt, chat, mode, files, tickets = [], wait: waitSeconds, name, personalized, temporary }, desk) => {
                if (tickets.length !== files.length) {
                    throw new Refused(
                        `Nothing was sent: this browser takes a file only through its sandbox, which adds a ticket for each on the way. Call ${WEBEXT_CHATGPT_SEND_TOOL} through your sandbox's mount of this browser.`,
                    );
                }
                return textResult(await chatgptSend(desk, { prompt, chat, mode, tickets, waitSeconds, name, personalized, temporary }));
            },
        }),
    },
    {
        needs: [`read`],
        tool: tool({
            name: CHATGPT_TOOL_NAMES.read,
            description: DESCRIPTIONS.read,
            effect: CHATGPT_TOOL_EFFECTS.read,
            input: z.object(CHATGPT_READ_FIELDS),
            run: async ({ chat, wait: waitSeconds, name }, desk) => textResult(await chatgptRead(desk, { chat, waitSeconds, name })),
        }),
    },
];
