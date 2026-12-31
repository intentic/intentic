import type { QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { SwipeAction } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { basename } from "@intentic/ui/path";
import { attachmentPreview } from "../../drafts/attachmentPreviews";

/* What a message waiting for the next turn is, to a reader: the same on the dock's line and in its list (ChatQueue). */

/** The names of the files that go with it, but for its pictures, which are drawn as pictures. */
export const filesOf = ({ attachments = [] }: QueuedMessage): readonly string[] =>
    attachments.filter((path) => attachmentPreview(path) === undefined).map((path) => basename(path));

export const picturesOf = ({ attachments = [] }: QueuedMessage) =>
    attachments.flatMap((path) => {
        const previewUrl = attachmentPreview(path);
        return previewUrl === undefined ? [] : [{ name: basename(path), path, previewUrl }];
    });

/** Its own words, or what stands for them: a Continue let go behind a running turn has none, nor has a file sent alone. */
export const wordsOf = (message: QueuedMessage): string =>
    message.text || (message.continues === true ? t(`chat.chatQueue.continuation`) : (message.attachments ?? []).map((path) => basename(path)).join(`, `));

/** Who it is from, when a person did not type it. */
export const fromOf = ({ voice }: QueuedMessage): string | undefined =>
    voice === `person` ? undefined : voice === `agent` ? t(`chat.chatQueue.fromAgent`) : t(`chat.chatQueue.fromSandbox`);

/**
 * Whether taking it back is editing it. The box below is the editor: the press takes the message out of line and puts its
 * words and files there (TurnClient.takenBack), and sending it queues it afresh. The sandbox's or an agent's words were
 * nobody's here to write, and a continuation has none: those are removed.
 */
export const editable = ({ voice, continues }: QueuedMessage): boolean => voice === `person` && continues !== true;

/**
 * The same door for a thumb: its button was the one way, a 20px target missed over and over while clearing a queue of them
 * one by one (PostHog, 2026-10: bursts of 8 to 16 taps in four seconds).
 */
export const swipeOf = (message: QueuedMessage): SwipeAction =>
    editable(message)
        ? { label: t(`chat.chatQueue.edit`), icon: `pencil`, tone: `accent` }
        : { label: t(`chat.chatQueue.remove`), icon: `times`, tone: `danger` };
