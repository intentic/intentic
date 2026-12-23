import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { messageBlocks } from "./prose.js";

const chunk = (text: string, messageId?: string): SessionUpdate => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
    ...(messageId === undefined ? {} : { messageId }),
});

test("a chunk of another message ends the one before it, and an agent that names none is never cut", () => {
    const owed = messageBlocks();
    const chunks = [chunk("You", "m1"), chunk("'ve picked it.", "m1"), chunk("(a notice)"), chunk("Seen.", "m2"), chunk(" On it.", "m2")];
    expect(chunks.map(owed)).toEqual([undefined, undefined, undefined, { kind: "text_end" }, undefined]);

    const unnamed = messageBlocks();
    expect([chunk("a"), chunk("b")].map(unnamed)).toEqual([undefined, undefined]);
});
