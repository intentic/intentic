import { messageOr } from "@intentic/extension-ui";
import { onBeforeUnmount, onMounted, type Ref, ref, shallowRef } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import { FILE_BYTES_MAX } from "../limits";
import { prepared, renamed } from "../widget/panel/picture";
import type { VisitorFile } from "../wire";
import { routeOf } from "./visitors";

/* A CHAT'S FILES, both ways: what the visitor sent, read through the backend as everything of theirs is, and what goes with a
   reply, put there the moment it is picked so that Send waits for nothing. */

export type PictureFile = Pick<VisitorFile, `type` | `gone`>;
/** Drawn where it stands. What a browser may run something from, an SVG, is a file like any other. */
export const isPicture = ({ type, gone }: PictureFile): boolean => gone !== true && /^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/u.test(type);

const bytesOf = async (chat: string, { id }: Pick<VisitorFile, `id`>): Promise<Blob> => {
    const answer = await host().backend.request(routeOf(chat, `files/${id}`));
    if (!answer.ok) {
        throw new Error(t(`visitors.files.gone`));
    }
    return answer.blob();
};

/** A picture's own address in this browser, once it has come near the screen. */
export const useDrawn = (chat: string, file: VisitorFile, seat: Ref<HTMLElement | undefined>): { readonly url: Ref<string | undefined>; readonly failed: Ref<boolean> } => {
    const url = ref<string>();
    const failed = ref(false);
    let isGone = false;
    const read = async (): Promise<void> => {
        try {
            const bytes = await bytesOf(chat, file);
            if (!isGone) {
                url.value = URL.createObjectURL(bytes);
            }
        } catch {
            // its place says so, in the picture's own room
            failed.value = true;
        }
    };
    const near = new IntersectionObserver(
        (seen) => {
            if (seen.some((entry) => entry.isIntersecting)) {
                near.disconnect();
                void read();
            }
        },
        { rootMargin: `600px` },
    );
    onMounted(() => seat.value !== undefined && near.observe(seat.value));
    onBeforeUnmount(() => {
        isGone = true;
        near.disconnect();
        if (url.value !== undefined) {
            URL.revokeObjectURL(url.value);
        }
    });
    return { url, failed };
};

/** One file saved on this computer. */
export const save = async (chat: string, file: VisitorFile): Promise<void> => {
    const url = URL.createObjectURL(await bytesOf(chat, file));
    Object.assign(document.createElement(`a`), { href: url, download: file.name }).click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** A file picked for a reply. */
export interface PutFile {
    readonly key: string;
    readonly name: string;
    readonly size: number;
    readonly preview: string | undefined;
    /** What the backend calls it, once it is there. */
    readonly id?: string | undefined;
    readonly problem?: string | undefined;
}

const put = async (chat: string, file: File): Promise<string> => {
    const { file: bytes, type, width, height } = await prepared(file);
    const about = new URLSearchParams({ name: renamed(file.name, file.type, type), type, size: String(bytes.size) });
    if (width !== undefined && height !== undefined) {
        about.set(`width`, String(width));
        about.set(`height`, String(height));
    }
    const { id } = await host().backend.json<{ readonly id: string }>(`${routeOf(chat, `files`)}?${about}`, { method: `POST`, headers: { "content-type": `application/octet-stream` }, body: bytes });
    return id;
};

/** The files of the reply being written, each on its way from the moment it is added. */
export const usePutFiles = (chat: () => string) => {
    const files = shallowRef<readonly PutFile[]>([]);
    const change = (key: string, to: Partial<PutFile>): void => {
        files.value = files.value.map((file) => (file.key === key ? { ...file, ...to } : file));
    };
    const add = (picked: Iterable<File>): void => {
        for (const file of picked) {
            const key = crypto.randomUUID();
            const isOver = file.size > FILE_BYTES_MAX;
            const preview = isPicture(file) ? URL.createObjectURL(file) : undefined;
            files.value = [...files.value, { key, name: file.name, size: file.size, preview, ...(isOver ? { problem: t(`visitors.files.large`) } : {}) }];
            if (!isOver) {
                void put(chat(), file).then(
                    (id) => change(key, { id }),
                    (error: unknown) => change(key, { problem: messageOr(error, t(`visitors.failed`)) }),
                );
            }
        }
    };
    const drop = (keys: readonly string[]): void => {
        for (const { key, preview } of files.value) {
            if (preview !== undefined && keys.includes(key)) {
                URL.revokeObjectURL(preview);
            }
        }
        files.value = files.value.filter(({ key }) => !keys.includes(key));
    };
    onBeforeUnmount(() => drop(files.value.map(({ key }) => key)));
    return { files, add, drop };
};
