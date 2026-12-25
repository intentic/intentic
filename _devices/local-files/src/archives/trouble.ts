// Why an archive could not be opened as a folder. The app picks its own sentence by `trouble` (its browser/documents.rs); a
// folder's tree, which opens one in place, is told the message.
export type ArchiveTrouble = `locked` | `too-large` | `unreadable`;

export class ArchiveError extends Error {
    constructor(
        readonly trouble: ArchiveTrouble,
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = `ArchiveError`;
    }
}

export const locked = (): ArchiveError => new ArchiveError(`locked`, `This archive needs a password.`);
export const tooLarge = (): ArchiveError => new ArchiveError(`too-large`, `This archive is too large to open here.`);
/** `why` is for the log: what a reader or a tool said of the file. */
export const unreadable = (why: unknown): ArchiveError => new ArchiveError(`unreadable`, `This archive couldn't be read.`, { cause: why });
