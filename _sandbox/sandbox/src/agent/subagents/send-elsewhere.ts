import { conversationTurnReader } from "../../auth/scope/turn-reader.js";
import type { Services } from "../../composition.js";
import { resolveFleetHandle } from "../../conversations/recall/fleet-handles.js";
import { messageConversation, type SenderTurnRead } from "../../conversations/recall/fleet-message.js";
import { readableHandle } from "../../conversations/recall/fleet-reads.js";
import { MAX_MESSAGE_CHARS } from "../../conversations/recall/fleet-writes.js";
import { noSuchChild } from "./child-held.js";
import type { ChildActionResult, ChildParent } from "./children.js";
import { ranInProcess } from "./subagents.js";

/* WORDS TO ANYTHING THAT IS NOT A SUBAGENT OF THE SENDER'S (2026-12-28). `send` reached a conversation's own children and
   nothing else; a peer was the `agents message` command's and another sandbox the `contacts send` command's, so an agent
   had to know which of the three it was speaking to before it could speak. `send` takes any of them now, and each keeps
   its own rules: a peer's words are judged, counted and answered as `agents message`'s are (fleet-message.ts), a
   contact's go through the owner's guardrail on a message out (s2s/messages/send-guard.ts). A conversation of this
   sandbox goes before a contact of that name: a contact names itself, and could take a conversation's words by it. */

const nobody = (to: string): ChildActionResult => ({
    ok: false,
    message: `Nothing answers to \`${to}\`: no subagent of this conversation (\`agents list\`), no conversation of this sandbox (\`agents find "<text>"\`), and no contact it may write to (\`contacts\`).`,
});

export const sendElsewhere = async (
    services: Services,
    parent: ChildParent,
    to: string,
    message: string,
    senderTurn?: SenderTurnRead,
): Promise<ChildActionResult> => {
    const { conversationId } = parent;
    if (ranInProcess(services.conversations, conversationId, to)) {
        return noSuchChild(services, parent, to);
    }
    // One this turn may not read is as no conversation, as `agents message` answers it.
    const named = readableHandle(await resolveFleetHandle(services, to), await conversationTurnReader(services, conversationId));
    if (named.kind === "unknown") {
        return (await services.contactWords(conversationId, to, message)) ?? nobody(to);
    }
    if (message.length > MAX_MESSAGE_CHARS) {
        return { ok: false, message: `Nothing was sent: a message to another conversation is at most ${MAX_MESSAGE_CHARS} characters, and this is ${message.length}. Name a file it can read instead.` };
    }
    const outcome = await messageConversation(services, conversationId, to, message, undefined, undefined, senderTurn);
    if (outcome.ok) {
        return { ok: true, note: `To the conversation \`${outcome.to}\`. ${outcome.note}` };
    }
    const candidates = outcome.candidates?.map((entry) => `\`${entry.id}\`${entry.social.title === undefined ? "" : ` (${entry.social.title.text})`}`);
    return { ok: false, message: candidates === undefined ? outcome.message : `${outcome.message} ${candidates.join(", ")}` };
};
