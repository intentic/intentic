import { secretReference } from "@intentic/sandbox-contract/policy/secrets/secret-reference";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRouteAt } from "../../../../client/sandbox/useDaemonRoutes";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { useOperation } from "../../../../workbench/operations/operations";

// AN ANSWER THAT IS A SECRET, from whichever field took it: a row of what a reply asked (LeftOpenRow), its line
// (ChatLeftOpen), a question card's own words (ChatQuestionCard). The value goes to the sandbox's store and the answer
// carries its reference, so it is never in a message, a draft or the transcript. Until 2026-12-28 only the card an agent
// raised for one took it: "provide the sudo password" was answered "I'll give that as secret", and a turn went by before
// that card came.
//
// The value is held by its field alone, in memory, until the answer is sent; one that could not be stored stays there.

/** One value to store: what asked for it, and what becomes of the answer once it is stored. */
export interface SecretToKeep {
    readonly asked: string;
    readonly value: string;
    /** Takes the reference in the value's place at once, so a send that fails further on does not store it twice. */
    readonly kept: (reference: string) => void;
}

/** Whether a field holds a value to store, rather than none or nothing typed yet. */
export const secretGiven = (value: string | undefined): value is string => value !== undefined && value.trim() !== ``;

// A single line loses the whitespace a paste drags along; a value with lines (a key file) is kept exactly.
const exactly = (value: string): string => (value.trim().includes(`\n`) ? value : value.trim());

// What the route takes of the question (schemas/needs.ts SecretAnswerInputSchema).
const ASKED_MAX = 2_000;

export const useSecretAnswer = (conversation: () => Conversation | undefined) => {
    const access = useAccess();
    const keeping = useOperation(() => `secret-answer/${conversation()?.conversationId ?? ``}`);
    return {
        /** Whether this reader's answers may be secrets, on the sandbox this chat is on. */
        offered: computed(() => {
            const chat = conversation();
            return chat !== undefined && supportsRouteAt(chat.box.value, `needs.keepSecret`) && (!access.known.value || access.can(`needs.keepSecret`));
        }),
        busy: keeping.busy,
        /** Why the last one could not be stored, until it is tried again. */
        notice: keeping.failure,
        /** Stores each in turn; whether all of them are. */
        keep: async (secrets: readonly SecretToKeep[]): Promise<boolean> => {
            const chat = conversation();
            if (chat === undefined || secrets.length === 0) {
                return secrets.length === 0;
            }
            const { conversationId } = chat;
            const at = chat.box.value;
            const ended = await keeping.run({
                what: t(`chat.answer.keeping`),
                failed: t(`chat.answer.couldNotKeep`),
                task: async () => {
                    for (const { asked, value, kept } of secrets) {
                        const { name } = await sandboxRpc.needs.keepSecret({ conversationId, asked: asked.slice(0, ASKED_MAX), value: exactly(value) }, { context: { at } });
                        kept(secretReference(name));
                    }
                },
            });
            return ended?.state === `done`;
        },
    };
};
