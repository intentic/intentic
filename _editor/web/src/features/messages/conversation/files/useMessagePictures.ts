import { computed, onBeforeUnmount, onMounted, type Ref, ref, shallowRef } from "vue";
import { useMessageBytes } from "../../../../models/messages/rich/messageBytes";
import { mediaType } from "../../../../models/messages/rich/messageFiles";
import { useSaveFile } from "../../../../models/messages/rich/messageSaves";
import { stopWaiting, whenNear } from "../../../../models/workspace/home/nearViewport";
import type { ViewerPicture } from "../../../chat/transcript/attachments/PictureViewer.vue";

// WHAT A MESSAGE SHOWS IN PLACE, as addresses this window can draw: its pictures, whether they stand under the words
// (MessageMedia) or in the words where they name them (MessageWords), and its recordings and sounds. The bytes are read
// once `root` comes near the screen rather than as the conversation opens, and the addresses let go when the message
// does, so a long conversation of screenshots costs what is in sight. A file that cannot be read is handed back
// (`unreadable`), for the message to offer as a file to download instead.

export const useMessageUrls = (
    message: () => string,
    names: () => readonly string[],
    root: Readonly<Ref<HTMLElement | null>>,
    unreadable: (name: string) => void,
) => {
    const bytes = useMessageBytes();

    // Each file's bytes as an address, typed by its name (the daemon answers every file as plain bytes).
    const urls = shallowRef<ReadonlyMap<string, string>>(new Map());
    let closed = false;
    const read = async (name: string): Promise<void> => {
        try {
            const blob = await bytes.read(message(), name);
            if (closed) {
                return;
            }
            urls.value = new Map(urls.value).set(name, URL.createObjectURL(new Blob([blob], { type: mediaType(name) })));
        } catch {
            // allow(silent-catch): a file whose bytes cannot be had is offered as the file it is, whose download says why.
            unreadable(name);
        }
    };

    onMounted(() => {
        if (root.value !== null && names().length > 0) {
            whenNear(root.value, () => names().forEach((name) => void read(name)));
        }
    });
    onBeforeUnmount(() => {
        closed = true;
        if (root.value !== null) {
            stopWaiting(root.value);
        }
        urls.value.forEach((url) => URL.revokeObjectURL(url));
    });
    return urls;
};

/** The viewer a message's pictures open in: where it stands by name, its filmstrip, and what is on its stage. */
export const usePictureViewer = (message: () => string, pictures: () => readonly string[], urls: Readonly<Ref<ReadonlyMap<string, string>>>) => {
    const { save } = useSaveFile(message);
    const open = ref(false);
    const at = ref<string>();
    const show = (name: string): void => {
        at.value = name;
        open.value = true;
    };
    const viewed = computed((): ViewerPicture[] => pictures().map((name) => ({ key: name, name, tile: urls.value.get(name), group: message() })));
    const current = computed(() => (at.value !== undefined && pictures().includes(at.value) ? at.value : pictures()[0]));
    const drawn = computed(() => {
        const url = current.value === undefined ? undefined : urls.value.get(current.value);
        return url === undefined ? undefined : { url };
    });
    const download = (): void => {
        if (current.value !== undefined) {
            void save(current.value);
        }
    };

    return { open, at, show, viewed, drawn, download };
};
