import { Zip, ZipPassThrough } from "fflate";

export interface Original {
    path: string;
    file: File;
}
export interface Move extends Original {
    destination: string;
}

const kinds = {
    Images: "avif bmp gif heic jpeg jpg png raw svg tiff webp",
    Documents: "doc docx md odt pdf ppt pptx rtf txt",
    Data: "csv json ods parquet tsv xls xlsx xml",
    Video: "avi m4v mkv mov mp4 webm",
    Audio: "aac flac m4a mp3 ogg wav",
    Archives: "7z gz rar tar zip",
    Code: "astro css go html js jsx py rs sh ts tsx vue",
};

const categories = new Map(Object.entries(kinds).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind] as const)));

// Never use a supplied directory in a ZIP path. Disambiguate names even on case-insensitive filesystems.
function safeName(name: string): string {
    const cleaned =
        name
            .normalize("NFC")
            .replace(/[\\/<>:"|?*\p{Cc}]/gu, "_")
            .replace(/[. ]+$/u, "") || "file";
    return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function organize(files: Original[], byExtension: boolean): Move[] {
    const occupied = new Set<string>();
    const copies = new Map<string, number>();
    return files.map(({ file, path }) => {
        const name = safeName(file.name);
        const dot = name.lastIndexOf(".");
        const split = dot <= 0 ? name.length : dot;
        const ext = name.slice(split + 1).toLowerCase();
        const folder = byExtension ? (ext ? safeName(ext.toUpperCase()) : "No extension") : (categories.get(ext) ?? "Other");
        const base = `${folder}/${name}`;
        const key = base.toLowerCase();
        let destination = base;
        let copy = copies.get(key) ?? 1;
        while (occupied.has(destination.toLowerCase())) {
            destination = `${folder}/${name.slice(0, split)} (${++copy})${name.slice(split)}`;
        }
        copies.set(key, copy);
        occupied.add(destination.toLowerCase());
        return { file, path, destination };
    });
}

// ZIP32 stores offsets in four bytes. Account for both headers, the data descriptor and the directory end.
export async function archive(moves: Move[], progress: (count: number) => void): Promise<Blob> {
    const encoder = new TextEncoder();
    const bytes = moves.reduce((n, move) => n + move.file.size + 92 + encoder.encode(move.destination).length * 2, 22);
    if (moves.length >= 65535 || bytes >= 2 ** 32 - 1) {
        throw new Error("This exceeds the ZIP format limit. Choose a smaller folder.");
    }
    const parts: BlobPart[] = [];
    const zip = new Zip((error, chunk) => {
        if (error) {
            throw error;
        }
        // SAFETY: ZIP headers and the File stream's chunks are backed by ordinary ArrayBuffers.
        parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
    });
    let count = 0;
    for (const { file, destination } of moves) {
        const entry = new ZipPassThrough(destination);
        if (file.lastModified >= Date.UTC(1981, 0) && file.lastModified < Date.UTC(2107, 0)) {
            entry.mtime = file.lastModified;
        }
        zip.add(entry);
        const reader = file.stream().getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            entry.push(value);
        }
        entry.push(new Uint8Array(), true);
        progress(++count);
    }
    zip.end();
    return new Blob(parts, { type: "application/zip" });
}
