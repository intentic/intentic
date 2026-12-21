import { computed, onBeforeUnmount, onMounted, type Ref, ref, shallowRef } from "vue";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { pictureType } from "../../../models/messages/messagePictures";
import { stopWaiting, whenNear } from "../../../models/workspace/home/nearViewport";
import type { ViewerPicture } from "../../chat/transcript/attachments/PictureViewer.vue";

// THE PICTURES A MESSAGE CARRIES, as bytes this window can draw and a viewer can walk: whether they stand as thumbnails
// over the words (MessagePictures) or in the words where they name them (MessageWords). The bytes are read from the
// daemon once `root` comes near the screen rather than as the conversation opens, and let go when it closes, so a long
// conversation of screenshots costs what is in sight. A picture that cannot be read is handed back (`unreadable`), for
// the message to offer as a file to download instead.

export const useMessagePictures = (
    message: () => string,
    pictures: () => readonly string[],
    root: Readonly<Ref<HTMLElement | null>>,
    unreadable: (name: string) => void,
) => {
    const api = useMessagesApi();

    // Each picture's bytes as a URL an <img> draws, typed by its name (the daemon answers every file as plain bytes).
    const urls = shallowRef<ReadonlyMap<string, string>>(new Map());
    let closed = false;
    const read = async (name: string): Promise<void> => {
        try {
            const blob = await api.file(message(), name);
            if (closed) {
                return;
            }
            urls.value = new Map(urls.value).set(name, URL.createObjectURL(new Blob([blob], { type: pictureType(name) })));
        } catch {
            // allow(silent-catch): a picture whose bytes cannot be had is offered as the file it is, whose download says why.
            unreadable(name);
        }
    };

    onMounted(() => {
        if (root.value !== null && pictures().length > 0) {
            whenNear(root.value, () => pictures().forEach((name) => void read(name)));
        }
    });
    onBeforeUnmount(() => {
        closed = true;
        if (root.value !== null) {
            stopWaiting(root.value);
        }
        urls.value.forEach((url) => URL.revokeObjectURL(url));
    });

    // The viewer: where it stands by name, what its filmstrip holds, and the picture on its stage once its bytes are here.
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
    // Saved under its own name from the bytes already here.
    const download = (): void => {
        const url = current.value === undefined ? undefined : urls.value.get(current.value);
        if (url === undefined || current.value === undefined) {
            return;
        }
        const anchor = document.createElement(`a`);
        anchor.href = url;
        anchor.download = current.value;
        anchor.click();
    };

    return { urls, open, at, show, viewed, drawn, download };
};
