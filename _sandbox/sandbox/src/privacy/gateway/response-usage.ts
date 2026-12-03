/* WHAT A MESSAGES RESPONSE CHARGED FOR THE CACHE, read off its bytes as they pass and never held back.

   A streamed answer states its usage in its opening event (`message_start`), within its first few hundred bytes; a
   whole one states it at its end. So the tap reads at most the first HEAD_CHARS and keeps the last TAIL_CHARS, and
   tells `done` once: as soon as the opening event is through, or when the body ends (with nothing, for an answer that
   held no usage, an error). Only numbers are read. */

export interface CacheUsage {
    readonly read: number;
    readonly written: number;
    readonly input: number;
}

const HEAD_CHARS = 32_768;
const TAIL_CHARS = 8_192;

// Each count by its exact key, quotes included, so `input_tokens` never matches inside a longer key.
const READ = /"cache_read_input_tokens"\s*:\s*(\d+)/u;
const WRITTEN = /"cache_creation_input_tokens"\s*:\s*(\d+)/u;
const INPUT = /"input_tokens"\s*:\s*(\d+)/u;

const field = (text: string, key: RegExp): number | undefined => {
    const found = key.exec(text);
    return found?.[1] === undefined ? undefined : Number(found[1]);
};

// The usage object's counts in `text`, the first of each; undefined when it names none of them.
export const usageIn = (text: string): CacheUsage | undefined => {
    const read = field(text, READ);
    const written = field(text, WRITTEN);
    const input = field(text, INPUT);
    return read === undefined && written === undefined && input === undefined ? undefined : { read: read ?? 0, written: written ?? 0, input: input ?? 0 };
};

// The opening event's data line, once all of it has arrived.
const openingLine = (head: string): string | undefined => {
    const at = head.indexOf('"message_start"');
    if (at === -1) {
        return undefined;
    }
    const end = head.indexOf("\n", at);
    return end === -1 ? undefined : head.slice(head.lastIndexOf("\n", at) + 1, end);
};

/** The same body, read for its usage on the way through. */
export const usageTap = (done: (usage: CacheUsage | undefined) => void): TransformStream<Uint8Array, Uint8Array> => {
    const decoder = new TextDecoder();
    let head = "";
    let tail = "";
    let told = false;
    const tell = (usage: CacheUsage | undefined): void => {
        if (!told) {
            told = true;
            done(usage);
        }
    };
    return new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
            controller.enqueue(chunk);
            if (told) {
                return;
            }
            const text = decoder.decode(chunk, { stream: true });
            if (head.length < HEAD_CHARS) {
                head += text.slice(0, HEAD_CHARS - head.length);
                const line = openingLine(head);
                if (line !== undefined) {
                    tell(usageIn(line));
                    return;
                }
            }
            tail = (tail + text).slice(-TAIL_CHARS);
        },
        flush: () => {
            tell(usageIn(tail === "" ? head : tail));
        },
    });
};
