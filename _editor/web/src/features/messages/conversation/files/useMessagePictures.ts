import { computed, type ComputedRef, onBeforeUnmount, onMounted, type Ref, ref, shallowRef, watch } from "vue";
import { useMessageBytes } from "../../../../models/messages/rich/messageBytes";
import { mediaType, type MessageFile } from "../../../../models/messages/rich/messageFiles";
import { useSaveFile } from "../../../../models/messages/rich/messageSaves";
import { type MessageStill, useKeptStills } from "../../../../models/messages/rich/messageStills";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { stopWaiting, whenNear } from "../../../../models/workspace/home/nearViewport";
import type { ViewerPicture } from "../../../chat/transcript/attachments/PictureViewer.vue";

// WHAT A MESSAGE SHOWS IN PLACE, as addresses this window can draw: its pictures and a frame of each recording, whether
// they stand under the words (MessageMedia) or in the words where they name them (MessageWords); the recordings as they are
// played; and its sounds. Nothing is asked for until `root` comes near the screen, and a file whole only once something
// needs it so, so a long conversation of screenshots costs what is in sight. A file that cannot be read is handed back
// (`unreadable`), for the message to offer as a file to download instead.

type Root = Readonly<Ref<HTMLElement | null>>;

const onceNear = (root: Root, wanted: () => boolean, near: () => void): void => {
    onMounted(() => {
        if (root.value !== null && wanted()) {
            whenNear(root.value, near);
        }
    });
    onBeforeUnmount(() => {
        if (root.value !== null) {
            stopWaiting(root.value);
        }
    });
};

/** What to draw of each file, by name (messageStills.ts): missing while it is on its way, and there at once when kept. */
export const useMessageStills = (message: () => string, files: () => readonly MessageFile[], root: Root): ComputedRef<ReadonlyMap<string, MessageStill>> => {
    const kept = useKeptStills();
    const near = ref(false);
    onceNear(
        root,
        () => files().length > 0,
        () => {
            near.value = true;
        },
    );
    return computed(() => {
        const drawn = new Map<string, MessageStill>();
        for (const file of files()) {
            const still = (near.value ? kept.get : kept.held)(message(), file);
            if (still !== undefined) {
                drawn.set(file.name, still);
            }
        }
        return drawn;
    });
};

// Files whole, each as an address typed by its name (the daemon answers every file as plain bytes), let go with whatever asked.
const useFileUrls = (message: () => string) => {
    const bytes = useMessageBytes();
    const made = new Set<string>();
    let closed = false;
    onBeforeUnmount(() => {
        closed = true;
        made.forEach((url) => URL.revokeObjectURL(url));
    });
    return async (name: string): Promise<string | undefined> => {
        const blob = await bytes.read(message(), name);
        if (closed) {
            return undefined;
        }
        const url = URL.createObjectURL(new Blob([blob], { type: mediaType(name) }));
        made.add(url);
        return url;
    };
};

/** The addresses of files read whole once the message nears the screen: its sounds, whose waveform is drawn from them. */
export const useMessageUrls = (message: () => string, names: () => readonly string[], root: Root, unreadable: (name: string) => void) => {
    const urlOf = useFileUrls(message);
    const urls = shallowRef<ReadonlyMap<string, string>>(new Map());
    const read = async (name: string): Promise<void> => {
        try {
            const url = await urlOf(name);
            if (url !== undefined) {
                urls.value = new Map(urls.value).set(name, url);
            }
        } catch {
            // allow(silent-catch): a file whose bytes cannot be had is offered as the file it is, whose download says why.
            unreadable(name);
        }
    };
    onceNear(
        root,
        () => names().length > 0,
        () => names().forEach((name) => void read(name)),
    );
    return urls;
};

/**
 * A message's recordings as they are played: `play` finds where one is played from, the daemon as it goes (its beginning
 * plays before its end is here, and a seek asks for that part alone) or, from one that cannot, its bytes read whole.
 */
export const useMessagePlayer = (message: () => string, unreadable: (name: string) => void) => {
    const api = useMessagesApi();
    const urlOf = useFileUrls(message);
    const playing = shallowRef<ReadonlyMap<string, string>>(new Map());
    const asked = ref<ReadonlySet<string>>(new Set());
    const stop = (name: string): void => {
        playing.value = new Map([...playing.value].filter(([each]) => each !== name));
        asked.value = new Set([...asked.value].filter((each) => each !== name));
    };
    const play = async (name: string): Promise<void> => {
        if (asked.value.has(name)) {
            return;
        }
        asked.value = new Set(asked.value).add(name);
        try {
            // allow(silent-catch): refused a pass to stream it, it is read whole, which says for itself what is wrong.
            const url = (await api.playedFrom(message(), name).catch(() => undefined)) ?? (await urlOf(name));
            if (url !== undefined) {
                playing.value = new Map(playing.value).set(name, url);
            }
        } catch {
            // allow(silent-catch): a file whose bytes cannot be had is offered as the file it is, whose download says why.
            unreadable(name);
        }
    };
    return { playing, asked, play, stop };
};

/**
 * The viewer a message's pictures open in: where it stands by name, its filmstrip, and what is on its stage, the picture
 * the conversation already draws at once and its own file over it as soon as that is here.
 */
export const usePictureViewer = (message: () => string, pictures: () => readonly MessageFile[], stills: Readonly<Ref<ReadonlyMap<string, MessageStill>>>) => {
    const { save } = useSaveFile(message);
    const urlOf = useFileUrls(message);
    const open = ref(false);
    const at = ref<string>();
    const show = (name: string): void => {
        at.value = name;
        open.value = true;
    };
    const viewed = computed((): ViewerPicture[] => pictures().map(({ name }) => ({ key: name, name, tile: stills.value.get(name)?.url, group: message() })));
    const current = computed(() => pictures().find((file) => file.name === at.value) ?? pictures()[0]);

    // Each file read whole for the stage, kept while the message stands: walking back to one shows it as it was.
    const whole = shallowRef<ReadonlyMap<string, string>>(new Map());
    const gone = ref<ReadonlySet<string>>(new Set());
    watch([open, () => current.value?.name] as const, async ([opened, name]) => {
        if (!opened || name === undefined || whole.value.has(name) || stills.value.get(name)?.whole === true) {
            return;
        }
        try {
            const url = await urlOf(name);
            if (url !== undefined) {
                whole.value = new Map(whole.value).set(name, url);
            }
        } catch {
            // allow(silent-catch): the picture the conversation draws stays on the stage; with none, the stage says it is gone.
            gone.value = new Set(gone.value).add(name);
        }
    });
    const drawn = computed(() => {
        const file = current.value;
        if (file === undefined) {
            return undefined;
        }
        const url = whole.value.get(file.name) ?? stills.value.get(file.name)?.url;
        return url === undefined ? (gone.value.has(file.name) ? {} : undefined) : { url, size: file.frame };
    });
    const download = (): void => {
        if (current.value !== undefined) {
            void save(current.value.name);
        }
    };

    return { open, at, show, viewed, drawn, download };
};
