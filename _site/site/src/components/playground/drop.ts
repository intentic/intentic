import type { Original } from "../../lib/playground/organize";

export function chosen(files: FileList): Original[] {
    return Array.from(files, (file) => ({ file, path: file.webkitRelativePath || file.name }));
}

async function collect(entry: FileSystemEntry, files: Original[]): Promise<void> {
    if (entry.isFile) {
        // SAFETY: FileSystemEntry.isFile identifies a FileSystemFileEntry.
        const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
        files.push({ file, path: entry.fullPath.replace(/^\//u, "") });
    } else if (entry.isDirectory) {
        // SAFETY: FileSystemEntry.isDirectory identifies a FileSystemDirectoryEntry.
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        for (;;) {
            const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
            if (!batch.length) {
                break;
            }
            for (const child of batch) {
                await collect(child, files);
            }
        }
    }
}

export async function dropped(data: DataTransfer): Promise<Original[]> {
    // Capture every handle during the drop event, before the drag data store becomes inaccessible.
    const entries = Array.from(data.items)
        .filter((item) => item.kind === "file")
        .map((item) => item.webkitGetAsEntry?.());
    if (!entries.length || entries.some((entry) => !entry)) {
        return chosen(data.files);
    }
    const files: Original[] = [];
    for (const entry of entries) {
        if (entry) {
            await collect(entry, files);
        }
    }
    return files;
}
