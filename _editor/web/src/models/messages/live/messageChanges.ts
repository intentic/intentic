import type { S2sReact, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { PICKER_EMOJI } from "../../../components/reactions/pickerEmoji";
import { operationKey, useOperation } from "../../../workbench/operations/operations";
import { useMessagesApi } from "../messagesApi";
import { deliveryMark } from "../messagesView";
import { threadsChanged } from "../useMessages";

// WHAT CHANGES A MESSAGE ALREADY IN A CONVERSATION: the reactions each side leaves on it, and new words for one the reader
// sent. The daemon files a change at once and its outbox takes it to the contact, so the message says how one stands only
// when it did not get there: a contact on a build from before changes refuses them, and that is the one thing to say.

/** Whether the daemon takes reactions and edits: one from before them offers neither, and draws what it holds. */
export const reactionsServed = (): boolean => supportsRoute(`messages.react`);
export const editsServed = (): boolean => supportsRoute(`messages.edit`);

// REACTIONS.

/** On the bar over a message: the three answers a chat gives most. */
export const BAR_REACTIONS = [`👍`, `❤️`, `😂`] as const;
/** On a phone's sheet, as many as a thumb-sized row holds beside the way to the rest. */
export const SHEET_REACTIONS = [`👍`, `❤️`, `😂`, `😮`, `😢`, `🙏`] as const;
// The picker's first rows: what people answer each other with, before the marks a board needs.
const CHAT_REACTIONS = [`👍`, `❤️`, `😂`, `😮`, `😢`, `🙏`, `🎉`, `👀`, `😍`, `🤣`, `😎`, `😡`, `🙄`, `👋`] as const;
export const MESSAGE_REACTIONS: readonly string[] = [...new Set<string>([...CHAT_REACTIONS, ...PICKER_EMOJI])];

/** One emoji on a message: whose it is, which is also how many, since each side leaves one of each. */
export interface MessageChip {
    readonly emoji: string;
    readonly ours: boolean;
    readonly theirs: boolean;
}

/** A message's reactions as its chips: the contact's first, in the order they were left, then what only this side left. */
const messageChips = (theirs: readonly string[], ours: readonly string[]): MessageChip[] => [
    ...theirs.map((emoji) => ({ emoji, ours: ours.includes(emoji), theirs: true })),
    ...ours.filter((emoji) => !theirs.includes(emoji)).map((emoji) => ({ emoji, ours: true, theirs: false })),
];

/** This side's reactions with presses the daemon has not answered yet laid over them. */
const withPresses = (worn: readonly string[], presses: readonly S2sReact[]): readonly string[] => {
    const held = new Set(worn);
    for (const { emoji, on } of presses) {
        if (on) {
            held.add(emoji);
        } else {
            held.delete(emoji);
        }
    }
    return [...held];
};

const reacting = operationKey<void>()((message: string) => `messages/react/${message}`);

/**
 * A message's reactions, and the press that leaves one or takes it back. A press is drawn at once and goes out in its
 * turn, so pressing quickly never crosses itself; one that failed is taken off again and said.
 */
export const useReactions = (message: () => S2sThreadMessage) => {
    const api = useMessagesApi();
    const work = useOperation(() => reacting(message().id));
    const presses = shallowRef<readonly S2sReact[]>([]);
    const ours = computed(() => withPresses(message().reactions?.ours?.emojis ?? [], presses.value));
    const chips = computed(() => messageChips(message().reactions?.theirs?.emojis ?? [], ours.value));

    const press = async (emoji: string): Promise<void> => {
        const { id } = message();
        const pressed: S2sReact = { emoji, on: !ours.value.includes(emoji) };
        presses.value = [...presses.value, pressed];
        await work.run({
            what: t(`agents.agentReactions.react`),
            quiet: true,
            busy: `queue`,
            failed: t(`agents.agentReactions.couldNotReact`),
            task: async () => {
                await api.react(id, pressed);
                await threadsChanged();
            },
        });
        presses.value = presses.value.filter((each) => each !== pressed);
    };
    return { chips, worn: computed((): ReadonlySet<string> => new Set(ours.value)), press, failure: work.failure };
};

// EDITS.

/** Whether the reader may give this message new words: one they sent themselves, that the contact has or will have. */
export const mayEdit = (message: S2sThreadMessage, reader: string | undefined): boolean =>
    message.direction === `out` &&
    message.kind === `message` &&
    message.by?.kind === `person` &&
    reader !== undefined &&
    message.by.email.toLowerCase() === reader.toLowerCase() &&
    deliveryMark(message) !== `undelivered`;

const editing = operationKey<void>()((message: string) => `messages/edit/${message}`);

/** Gives a message new words, `saved` once they were taken. A failure stays on the message until it is saved again. */
export const useEdit = (message: () => string) => {
    const api = useMessagesApi();
    const work = useOperation(() => editing(message()));
    const save = async (text: string): Promise<void> => {
        const id = message();
        await work.run({
            what: t(`ui.action.edit`),
            quiet: true,
            failed: t(`sandbox.messages.edit.failed`),
            task: async () => {
                await api.edit(id, text);
                await threadsChanged();
            },
        });
    };
    return { save, saving: work.busy, saved: computed(() => work.operation.value?.state === `done`), failure: work.failure };
};

// WHAT DID NOT GET THERE.

export interface ChangeNotice {
    readonly what: `edit` | `reactions`;
    readonly words: string;
}

/** The changes from here the contact did not take, in words, for the line under the message. */
export const changesUndelivered = ({ edited, reactions }: Pick<S2sThreadMessage, `edited` | `reactions`>): ChangeNotice[] => {
    const said = (what: ChangeNotice[`what`], title: string, delivery: { readonly state: string; readonly reason?: string | undefined } | undefined): ChangeNotice[] =>
        delivery?.state === `undelivered` ? [{ what, words: [title, ...(delivery.reason === undefined ? [] : [delivery.reason])].join(` · `) }] : [];
    return [
        ...said(`edit`, t(`sandbox.messages.edit.undelivered`), edited?.delivery),
        ...said(`reactions`, t(`sandbox.messages.reactions.undelivered`), reactions?.ours?.delivery),
    ];
};

