import { extname } from "node:path";
import type { MediaKind } from "./api.js";

// What a file is sent as, by its extension, under the Agent Platform's rules: the types each kind accepts, and how
// large each may be. A file no rule names goes as a document of generic bytes, which WhatsApp accepts up to 16 MB.

const MB = 1_024 * 1_024;
export const SIZE_LIMITS = { image: 5 * MB, sticker: 500 * 1_024, video: 16 * MB, audio: 16 * MB, document: 16 * MB } as const satisfies Record<MediaKind, number>;

const TYPES = new Map<string, readonly [mime: string, kind: MediaKind]>([
    [".jpg", ["image/jpeg", "image"]],
    [".jpeg", ["image/jpeg", "image"]],
    [".png", ["image/png", "image"]],
    [".webp", ["image/webp", "sticker"]],
    [".mp4", ["video/mp4", "video"]],
    [".3gp", ["video/3gpp", "video"]],
    [".aac", ["audio/aac", "audio"]],
    [".m4a", ["audio/mp4", "audio"]],
    [".mp3", ["audio/mpeg", "audio"]],
    [".amr", ["audio/amr", "audio"]],
    [".ogg", ["audio/ogg", "audio"]],
    [".opus", ["audio/opus", "audio"]],
    [".pdf", ["application/pdf", "document"]],
    [".txt", ["text/plain", "document"]],
    [".doc", ["application/msword", "document"]],
    [".docx", ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"]],
    [".xls", ["application/vnd.ms-excel", "document"]],
    [".xlsx", ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "document"]],
    [".ppt", ["application/vnd.ms-powerpoint", "document"]],
    [".pptx", ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "document"]],
]);

export interface OutboundFile {
    readonly mimeType: string;
    readonly kind: MediaKind;
}

export const outboundOf = (path: string): OutboundFile => {
    const known = TYPES.get(extname(path).toLowerCase());
    return known === undefined ? { mimeType: "application/octet-stream", kind: "document" } : { mimeType: known[0], kind: known[1] };
};

// Only an image, a video and a document carry a caption, and only a document its file name.
export const takesCaption = (kind: MediaKind): boolean => kind === "image" || kind === "video" || kind === "document";

// The extension a downloaded file is saved under, from the MIME type WhatsApp stored it as.
export const extensionOf = (mimeType: string | undefined): string => {
    const bare = mimeType?.split(";")[0]?.trim().toLowerCase();
    const found = [...TYPES].find(([, [mime]]) => mime === bare)?.[0];
    return found ?? "";
};
