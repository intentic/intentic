import { inject, type InjectionKey } from "vue";
import { lazyByPath } from "../../../client/sandbox/lazyByPath";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { drawnEncodings, urlsOnScreen } from "../../workspace/home/thumbnails";
import { pictureType } from "../messagePictures";
import type { MessageFilesApi } from "../messageFilesApi";
import { sandboxMessagesApi } from "../messagesApi";
import { mediaType, type MessageFile } from "./messageFiles";

// WHAT A CONVERSATION DRAWS OF A MESSAGE'S PICTURES AND RECORDINGS: the daemon's picture of each at the size it stands at
// in the timeline, tens of kilobytes where the file is megabytes, or the picture's own file where that is as good (a small
// one, a drawing, one that moves). Kept for the sandbox rather than the conversation, up to a budget, so one opened again
// is drawn at once. The file whole is messageBytes.ts's, read when something wants it: the full-window view, a download.

/** One of them: its address, none once there is nothing of it to draw; `whole` when that is the file itself. */
export interface MessageStill {
    readonly url: string | undefined;
    readonly whole: boolean;
}

interface Held {
    readonly still: MessageStill;
    readonly bytes: number;
}

const BUDGET = 64 * 1024 * 1024;

// The types the daemon makes a smaller picture of (the daemon's message-looks.ts), and the size a file is worth one from.
const RENDERED = new Set([`image/png`, `image/jpeg`, `image/webp`, `image/avif`]);
const SMALL_BYTES = 48 * 1024;

const isPicture = (name: string): boolean => pictureType(name) !== undefined;
const isDrawnFromFile = ({ name, size }: MessageFile): boolean => isPicture(name) && (size <= SMALL_BYTES || !RENDERED.has(pictureType(name) ?? ``));

const keyOf = (message: string, file: MessageFile): string => JSON.stringify([message, file.name, isDrawnFromFile(file)]);

// Gone, not the reader's, or too large: a final answer. Anything else is a daemon still starting, which lazyByPath asks again.
const REFUSED = new Set([400, 403, 404, 413]);
const NOTHING: Held = { still: { url: undefined, whole: false }, bytes: 0 };

type Files = Pick<MessageFilesApi, `file` | `picture`>;

const read = async (files: Files, message: string, name: string, fromFile: boolean): Promise<Held> => {
    const smaller = fromFile ? undefined : await files.picture(message, name, await drawnEncodings());
    if (smaller !== undefined) {
        return { still: { url: URL.createObjectURL(smaller), whole: false }, bytes: smaller.size };
    }
    // A recording there is no frame of is played from its file, not drawn.
    if (!isPicture(name)) {
        return NOTHING;
    }
    const file = await files.file(message, name);
    // Typed by its name: the daemon answers every file as plain bytes.
    return { still: { url: URL.createObjectURL(new Blob([file], { type: mediaType(name) })), whole: true }, bytes: file.size };
};

export interface MessageStills {
    /** What to draw of a message's picture or recording, asked for the first time; undefined while it is on its way. */
    readonly get: (message: string, file: MessageFile) => MessageStill | undefined;
    /** The same if this window has it already, asking nothing of anyone. */
    readonly held: (message: string, file: MessageFile) => MessageStill | undefined;
}

export const keepStills = (files: Files): MessageStills => {
    const stills = lazyByPath(
        async (key: string): Promise<Held> => {
            // SAFETY: keyOf above is the only writer of these keys.
            const [message, name, fromFile] = JSON.parse(key) as [string, string, boolean];
            try {
                return await read(files, message, name, fromFile);
            } catch (error) {
                if (error instanceof SandboxHttpError && REFUSED.has(error.status)) {
                    return NOTHING;
                }
                throw error;
            }
        },
        {
            budget: BUDGET,
            weigh: ({ bytes }) => bytes,
            shown: () => {
                const urls = urlsOnScreen();
                return ({ still: { url } }) => url !== undefined && urls.has(url);
            },
            release: ({ still: { url } }) => {
                if (url !== undefined) {
                    URL.revokeObjectURL(url);
                }
            },
        },
    );
    return {
        get: (message, file) => stills.get(keyOf(message, file))?.still,
        held: (message, file) => stills.peek(keyOf(message, file))?.still,
    };
};

// The window's one, which outlives every conversation it is drawn in, so it reads through the daemon's own api rather than
// one a component was handed.
const kept = keepStills(sandboxMessagesApi);

export const MESSAGE_STILLS: InjectionKey<MessageStills> = Symbol(`message-stills`);

export const useKeptStills = (): MessageStills => inject(MESSAGE_STILLS, kept);
