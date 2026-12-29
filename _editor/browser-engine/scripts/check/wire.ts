// HOW THE APP AND THE WINDOWS' PROGRAM WRITE TO EACH OTHER (wire/src/lib.rs): two lengths, a line of JSON, and bytes that are
// not worth being JSON.
export const framed = (order: object, bytes: string | Uint8Array = ""): Buffer => {
    const [line, rest] = [Buffer.from(JSON.stringify(order)), Buffer.from(bytes)];
    const head = Buffer.alloc(8);
    head.writeUInt32LE(line.length, 0);
    head.writeUInt32LE(rest.length, 4);
    return Buffer.concat([head, line, rest]);
};

/** What comes over the socket, a piece at a time, as the frames it is made of. */
export class Frames {
    private left = Buffer.alloc(0);

    *take(more: Buffer): Generator<{ readonly line: string; readonly bytes: Buffer }> {
        this.left = Buffer.concat([this.left, more]);
        while (this.left.length >= 8) {
            const [line, bytes] = [this.left.readUInt32LE(0), this.left.readUInt32LE(4)];
            const end = 8 + line + bytes;
            if (this.left.length < end) {
                return;
            }
            const frame = this.left.subarray(0, end);
            this.left = this.left.subarray(end);
            yield { line: frame.toString("utf8", 8, 8 + line), bytes: Buffer.from(frame.subarray(8 + line)) };
        }
    }
}
