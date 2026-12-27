// A FILE'S CONTENTS ON THEIR WAY, inside the frames of a `bytes` answer (frames.ts): records of a 25-byte head and the
// bytes it announces. Many small files share a frame, a large one spans many; a record never spans two frames, so each
// frame is read by itself.
//
//   u32 number      the file's place in its tree's index
//   u8  flags       END: the file (or the part of it asked for) is whole; the rest say why it is not what was asked for
//   u32 length      how many bytes follow
//   f64 size, time  with END, what the file is on the source's disk once it was read

export const RECORD_HEAD_BYTES = 25;

export const RECORD = {
    end: 1,
    // Not there any more.
    gone: 2,
    // It was written to while it was read, so what came may be two halves.
    unsettled: 4,
    // There, and this sandbox cannot read it.
    unreadable: 8,
} as const;

export interface RecordHead {
    readonly n: number;
    readonly flags: number;
    readonly length: number;
    readonly size: number;
    // Whole milliseconds, as an index says it.
    readonly mtime: number;
}

export const writeRecordHead = (into: Buffer, at: number, head: RecordHead): void => {
    into.writeUInt32BE(head.n, at);
    into.writeUInt8(head.flags, at + 4);
    into.writeUInt32BE(head.length, at + 5);
    into.writeDoubleBE(head.size, at + 9);
    into.writeDoubleBE(head.mtime, at + 17);
};

export const readRecordHead = (from: Buffer, at: number): RecordHead | undefined =>
    from.length - at < RECORD_HEAD_BYTES
        ? undefined
        : {
              n: from.readUInt32BE(at),
              flags: from.readUInt8(at + 4),
              length: from.readUInt32BE(at + 5),
              size: from.readDoubleBE(at + 9),
              mtime: from.readDoubleBE(at + 17),
          };

/** A file's time as an index carries it. Written back as whole milliseconds, it reads the same on any file system. */
export const wholeMs = (mtimeMs: number): number => Math.round(mtimeMs);
