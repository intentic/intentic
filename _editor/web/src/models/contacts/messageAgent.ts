import { fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { offerWords } from "../conversations/drafts/offeredWords";
import { composeAbout, openConversation, showComposer } from "../fleet/agentActions";
import { openById } from "../fleet/useAgents-actions";
import { agentById, type FleetAgent } from "../fleet/useAgents-fleet";
import { quoteLine } from "./rich/messageMarkdown";

// A CONTACT'S MESSAGE GIVEN TO AN AGENT. Each message has a conversation of its own, its id derived from the message as a
// failure's is from the failure (agentFix.ts), so its draft never lands in another's composer, the message can say how the
// agent on it stands, and a second press finds that agent, in every window and for everyone in the sandbox.

type Given = Pick<S2sThreadMessage, `contact` | `id`>;

export const messageAgentId = (message: Given): string => `message-${fnvDigest(`${message.contact}/${message.id}`)}`;

/** The agent on this message, or the reader's unsent draft for one; undefined while nobody gave it to any. */
export const agentOn = (message: Given): FleetAgent | undefined => agentById(messageAgentId(message));

// Enough of the message to tell its draft from the next one's on a card, and no more: the agent reads the rest itself.
const SAID_CHARS = 60;
// The quote marks any of the catalogs puts around it, which its own words must not close early.
const QUOTE_MARKS = /["“”„«»]/gu;

const saidIn = (message: Pick<S2sThreadMessage, `text` | `attachments`>): string => {
    const line = quoteLine(message).replace(QUOTE_MARKS, `'`);
    if (line.length <= SAID_CHARS) {
        return line;
    }
    const cut = line.slice(0, SAID_CHARS);
    const space = cut.lastIndexOf(` `);
    return `${(space > SAID_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/u, ``)}…`;
};

type Told = Given & Pick<S2sThreadMessage, `thread` | `text` | `attachments`>;
// One newline, so the caret sits on the next line. A second one left a blank line in the draft, which read as a break added to the message.
const wordsAbout = (message: Told, contactName: string): string =>
    `${t(`sandbox.contacts.act.prompt`, { name: contactName, said: saidIn(message), thread: message.thread, message: message.id })}\n`;

/**
 * Opens the draft of an agent's first message about this one, unsent. It opens with who wrote and how it begins, which is
 * what its card and tab are called by, then names the message by what `messages show` takes: the agent reads the contact's
 * words there, as another sandbox's, never as the reader's own. One line under that is where the reader says what to do.
 */
export const giveToAgent = (message: Told, contactName: string): void => composeAbout(messageAgentId(message), wordsAbout(message, contactName));

/** The same words in the composer of a chat already here, unsent, after anything the reader was writing there. */
export const giveToChat = (chat: string, message: Told, contactName: string): void => {
    openById(chat);
    const conversation = openConversation(chat);
    if (conversation !== undefined) {
        offerWords(conversation, wordsAbout(message, contactName));
        showComposer(conversation);
    }
};
