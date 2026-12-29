import type { NextWay, SentMessage } from "../../../client/sandbox/streams/turnStream";
import { uuid } from "../../../lib/uuid";
import type { Conversation } from "../session/conversation";
import { chipOf } from "../session/queueCalls";

// A composer's words as a send takes them, and as they come back where the daemon never took them: the id they go out
// under, what they ask to start from, and the box they return to.
export class LeavingWords {
    // Words handed back to the composer after a send nobody answered, with the id they went out under: sent again
    // unchanged they keep it, so a daemon that took them after all answers the resend rather than delivering it twice.
    private unanswered: { readonly id: string; readonly text: string } | undefined;

    // What the last words to leave asked to start from (takeWay).
    private went: NextWay | undefined;

    constructor(private readonly composer: Pick<Conversation, "draft" | "attachments" | "nextWay">) {}

    /** The id a message goes out under: the one it was sent with before, when these are the same words handed back unanswered. */
    idFor(text: string): string {
        const earlier = this.unanswered?.text === text ? this.unanswered.id : undefined;
        this.unanswered = undefined;
        return earlier ?? uuid();
    }

    /**
     * What the reader chose the message to start from, taken as the words leave rather than on the daemon's answer: a second
     * message sent before it would carry a fresh start again, and leave the session the first one opened.
     */
    takeWay(): NextWay | undefined {
        const { nextWay } = this.composer;
        this.went = nextWay.value;
        nextWay.value = undefined;
        return this.went;
    }

    /** The last words to leave came back unsent: what they asked to start from is asked for again with them. */
    wayAgain(): void {
        this.composer.nextWay.value ??= this.went;
    }

    /** Words the daemon never took go back where they were typed, ahead of anything typed since, under the id they went out with, if any. */
    giveBack(sent: Pick<SentMessage, "text" | "attachments"> & Partial<SentMessage>, messageId?: string): void {
        const { draft, attachments, nextWay } = this.composer;
        draft.value = draft.value.trim() === `` ? sent.text : `${sent.text}\n\n${draft.value}`;
        nextWay.value ??= sent.way;
        attachments.value = [...sent.attachments.map(chipOf), ...attachments.value];
        this.unanswered = messageId === undefined ? undefined : { id: messageId, text: draft.value.trim() };
    }
}
