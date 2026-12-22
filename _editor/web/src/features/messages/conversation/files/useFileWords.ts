import { useLatest } from "@intentic/ui/async";
import { type MaybeRefOrGetter, shallowRef, toValue, watch } from "vue";
import { useMessageBytes } from "../../../../models/messages/rich/messageBytes";
import { type MessageFile, setOut, wordsIn } from "../../../../models/messages/rich/messageFiles";

/** A file's words once wanted: still being read, read, or none (its bytes are gone, or are not text). */
export type FileWords = { readonly state: `reading` } | { readonly state: `read`; readonly text: string } | { readonly state: `none` };

/** The words of one of a message's files, set out to be read, once `wanted`; read again when the file asked for changes. */
export const useFileWords = (message: () => string, file: () => MessageFile | undefined, wanted: MaybeRefOrGetter<boolean>) => {
    const bytes = useMessageBytes();
    const words = shallowRef<FileWords>({ state: `reading` });
    const latest = useLatest();
    watch(
        [message, () => file()?.name, () => toValue(wanted)] as const,
        ([id, name, asked]) => {
            const isLatest = latest();
            words.value = { state: `reading` };
            if (name === undefined || !asked) {
                return;
            }
            bytes
                .read(id, name)
                .then(wordsIn)
                .then(
                    (text): FileWords => (text === undefined ? { state: `none` } : { state: `read`, text: setOut(name, text) }),
                    // allow(silent-catch): what cannot be read is shown by its name, whose download says why.
                    (): FileWords => ({ state: `none` }),
                )
                .then((read) => {
                    if (isLatest()) {
                        words.value = read;
                    }
                });
        },
        { immediate: true },
    );
    return words;
};
