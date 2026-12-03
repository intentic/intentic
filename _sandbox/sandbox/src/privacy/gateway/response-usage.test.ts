import { type CacheUsage, usageIn, usageTap } from "./response-usage.js";

// The cache usage read off a Messages answer as it passes: from a stream's opening event, as soon as it is through, or
// from a whole body's end; the bytes themselves go on untouched.

const encoder = new TextEncoder();

// The body cut into the given pieces, piped through the tap; what came out, and what the tap told and when.
const tapped = async (pieces: readonly string[]): Promise<{ readonly out: string; readonly told: (CacheUsage | undefined)[] }> => {
    const told: (CacheUsage | undefined)[] = [];
    let pulled = 0;
    const source = new ReadableStream<Uint8Array>({
        pull: (controller) => {
            const piece = pieces[pulled];
            pulled += 1;
            if (piece === undefined) {
                controller.close();
                return;
            }
            controller.enqueue(encoder.encode(piece));
        },
    });
    const out = await new Response(
        source.pipeThrough(
            usageTap((usage) => {
                told.push(usage);
            }),
        ),
    ).text();
    return { out, told };
};

const START =
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":3,"cache_creation_input_tokens":1204,"cache_read_input_tokens":88210,"output_tokens":1}}}\n\n';
const REST =
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
    'event: message_delta\ndata: {"type":"message_delta","usage":{"input_tokens":9,"cache_creation_input_tokens":9,"cache_read_input_tokens":9,"output_tokens":40}}\n\n';

test("a stream's usage is its opening event's, not the closing delta's, its bytes going on as they came", async () => {
    const { out, told } = await tapped([START.slice(0, 70), START.slice(70), REST]);
    expect(told).toEqual([{ read: 88_210, written: 1204, input: 3 }]);
    expect(out).toBe(START + REST);
});

test("a whole answer's usage is read off its end", async () => {
    const body = JSON.stringify({
        id: "msg_2",
        content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: 'echo "input_tokens": 77' } }],
        usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 4096, output_tokens: 12 },
    });
    const { told } = await tapped([body.slice(0, 40), body.slice(40)]);
    expect(told).toEqual([{ read: 4096, written: 0, input: 5 }]);
});

test("an answer with no usage (a refusal) tells nothing, once", async () => {
    const { told } = await tapped(['{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}']);
    expect(told).toEqual([undefined]);
});

test("usageIn reads only the counts it names", () => {
    expect(usageIn('"usage":{"cache_read_input_tokens":12}')).toEqual({ read: 12, written: 0, input: 0 });
    expect(usageIn("nothing here")).toBeUndefined();
});
