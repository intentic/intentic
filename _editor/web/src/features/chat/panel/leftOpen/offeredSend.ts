import type { IconName, Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { type PendingAttachment, stagedFiles } from "../../drafts/useChatAttachments";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { sendBlockTitle } from "../../../../models/providers/sendAvailability";
import { useReopenPress } from "../../transcript/held/heldPresses";
import { useLimitResend } from "../pane/scheduledSend";

/* A LINE OF THE DOCK THAT WRITES THE NEXT MESSAGE GOES BY THE ACCOUNT THAT MESSAGE WOULD RUN ON, as the composer's own Send
   does. Until 2026-12-25 an offer taken up and a pressed answer went straight out: on a spent account, or a chat just switched to
   one, the press drew a working line for ten seconds and came back refused. So with a reopen ahead the press books the
   words for it and says when, and they wait at the transcript's foot. With nothing to
   wait for (an account that reads blocked, none connected) they go into the message box, whose Send says what is in the
   way and tries it all the same. */

/** What such a press does now: sends, books for the spent allowance's reopen, or writes the words into the composer. */
type OfferedWay = `now` | `reopen` | `draft`;

const GLYPH = { now: undefined, reopen: `clock`, draft: `pencil` } as const satisfies Record<OfferedWay, IconName | undefined>;

/** `active` is whether the line is drawn at all, so nothing counts down behind one that is not. */
export const useOfferedSend = (active: () => boolean) => {
    const t = useT();
    const { conversation, connected, send, attachments } = usePaneView();
    const { draftMessage } = useChatSurface();
    const reopen = useReopenPress(active, useLimitResend(() => conversation.value).arm);

    const way = computed((): OfferedWay => {
        if (!connected.value) {
            return `draft`;
        }
        if (reopen.reopenAt.value !== undefined) {
            return `reopen`;
        }
        return reopen.refusing.value ? `draft` : `now`;
    });
    const go = {
        now: (words, files) => void send(words, files.length === 0 ? undefined : stagedFiles(files)),
        reopen: (words, files) => reopen.bookNew(words, stagedFiles(files)),
        draft: (words, files) => {
            draftMessage?.(words);
            attachments.value = [...attachments.value, ...files];
        },
    } satisfies Record<OfferedWay, (words: string, files: readonly PendingAttachment[]) => void>;

    const sendLabel = (now: string): string => (way.value === `draft` ? t(`chat.chatLeftOpen.toMessage`) : now);

    return {
        way,
        say: (words: string, files: readonly PendingAttachment[] = []): void => go[way.value](words, files),
        /** The press's words where it sends answers: as given, or where they go instead. */
        sendLabel,
        /** The press's words where it asks for work alone: `now` as given, else when it goes, or where the words go. */
        doLabel: (now: string): string =>
            way.value === `reopen`
                ? reopen.labelled({ at: (when) => t(`chat.chatLeftOpen.doAt`, { when }), in: (when) => t(`chat.chatLeftOpen.doIn`, { when }) })
                : sendLabel(now),
        /** The glyph of a press that does not send now. */
        icon: computed((): IconName | undefined => GLYPH[way.value]),
        hint: computed((): Tip | undefined => {
            if (way.value === `reopen`) {
                return reopen.hint.value;
            }
            const reading = reopen.block.value;
            return way.value === `now`
                ? undefined
                : {
                      title: t(`chat.chatLeftOpen.toMessageHint`),
                      rows: reading === undefined ? [] : [{ label: t(`chat.composerIntent.lastReading`), value: sendBlockTitle(reading) }],
                  };
        }),
    };
};
