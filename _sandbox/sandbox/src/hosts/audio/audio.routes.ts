import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";
import { AUDIO_RATES, AudioRefused, type AudioReader } from "./audio-broker.js";
import { formatWriter, type FormatWriter } from "./audio-formats.js";
import type { AudioItem } from "./audio-reader.js";
import type { AudioReaderBy } from "./audio-stream.js";

/* THE `host-audio` DOOR (bin/host-audio): the owner's computers' sound, for a shell in the sandbox. `GET /audio/sources`
   lists every source granted or not (audio-listing.ts), `GET /audio/status` says what is being heard and whether the
   PulseAudio sources are up, and `GET /audio/stream?source=&rate=&channels=&format=s16le|wav|ogg` records one: the head
   waits until the computer's stream is heard (or refused, which answers JSON saying why, the switch by its card label),
   then the body is the sound until the caller hangs up or the stream ends for good.

   Who may: the agent token every CLI carries, a conversation's name believed only with its turn's proof, and a terminal
   naming none, recorded as such. Unlike the `devices` door this is not held to the computers a turn mounts: the card's
   hearing switches are the consent, enforced by the computer itself, and the same sound is a PulseAudio source any
   program here records from while those switches are on. */

const QuerySchema = z.object({
    source: z.string().min(1).max(200),
    rate: z.coerce.number().int().optional(),
    channels: z.union([z.literal("1"), z.literal("2")]).optional(),
    format: z.enum(["s16le", "wav", "ogg"]).default("wav"),
});

export type AudioDoorServices = Pick<Services, "audio" | "audioPulse">;

// Who a stream is for, or the refusal: a conversation named without its proof is refused.
const readerBy = (c: Context<AppEnv>): AudioReaderBy | { readonly refused: string } => {
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "unproven") {
        return { refused: unprovenTurnWords(claim.named) };
    }
    return claim.kind === "proven" ? { conversationId: claim.conversationId, label: "host-audio" } : { label: "host-audio in a terminal" };
};

const CONTENT_TYPES = { s16le: "application/octet-stream", wav: "audio/wav", ogg: "audio/ogg" } as const;

// Items up to the stream's start, or its end before one: nothing goes out until the computer is heard.
const untilStart = async (reader: AudioReader): Promise<{ readonly started: AudioItem[] } | { readonly ended: Extract<AudioItem, { type: "end" }> }> => {
    const held: AudioItem[] = [];
    for (;;) {
        const item = await reader.next();
        if (item === undefined || item.type === "end") {
            return { ended: item?.type === "end" ? item : { type: "end", reason: "error", message: "the stream ended before it was heard" } };
        }
        held.push(item);
        if (item.type === "start") {
            return { started: held };
        }
    }
};

const statusOfEnd = (reason: string): 403 | 404 | 409 => (reason === "refused" || reason === "revoked" ? 403 : reason === "lost" ? 404 : 409);

// The body: the held items, then the reader's, as the format's bytes; the caller hanging up closes the reader.
const bodyOf = (reader: AudioReader, held: readonly AudioItem[], writer: FormatWriter): ReadableStream<Uint8Array> => {
    const backlog = [...held];
    let headed = false;
    return new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            if (!headed) {
                headed = true;
                const head = writer.head();
                if (head !== undefined) {
                    controller.enqueue(head);
                }
            }
            for (;;) {
                const item = backlog.shift() ?? (await reader.next());
                if (item === undefined || item.type === "end") {
                    const tail = writer.end();
                    if (tail !== undefined) {
                        controller.enqueue(tail);
                    }
                    reader.close();
                    controller.close();
                    return;
                }
                const bytes = writer.item(item);
                if (bytes !== undefined && bytes.length > 0) {
                    controller.enqueue(bytes);
                    return;
                }
            }
        },
        cancel: () => reader.close(),
    });
};

const stream = async (services: AudioDoorServices, c: Context<AppEnv>): Promise<Response> => {
    const by = readerBy(c);
    if ("refused" in by) {
        return c.json({ error: by.refused }, 403);
    }
    const query = QuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return c.json({ error: `bad request: ${query.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` }, 400);
    }
    const { source, format } = query.data;
    const rate = query.data.rate ?? 16_000;
    const channels = query.data.channels === "2" ? 2 : 1;
    if (!AUDIO_RATES.has(rate)) {
        return c.json({ error: `a rate of ${rate} Hz cannot be decoded: ask for ${[...AUDIO_RATES].join(", ")}` }, 400);
    }
    let reader: AudioReader;
    try {
        reader = await services.audio.open(source, { rate, channels, mode: format === "ogg" ? "opus" : "pcm", by });
    } catch (error) {
        if (error instanceof AudioRefused) {
            return c.json({ error: error.message }, error.status);
        }
        throw error;
    }
    const opened = await untilStart(reader);
    if ("ended" in opened) {
        reader.close();
        return c.json({ error: opened.ended.message ?? `the stream ended (${opened.ended.reason})`, reason: opened.ended.reason }, statusOfEnd(opened.ended.reason));
    }
    const headers = { "content-type": CONTENT_TYPES[format], "cache-control": "no-store", "x-intentic-audio-rate": String(rate), "x-intentic-audio-channels": String(channels) };
    return new Response(bodyOf(reader, opened.started, formatWriter(format, rate, channels, `source=${source}`)), { status: 200, headers });
};

export const audioRawRoutes = defineRawRoutes((services: AudioDoorServices) => ({
    "GET /audio/sources": async (c: Context<AppEnv>): Promise<Response> => c.json({ sources: await services.audio.sources() }),
    "GET /audio/status": (c: Context<AppEnv>): Response => c.json({ streams: services.audio.streams(), pulse: services.audioPulse.status() }),
    "GET /audio/stream": (c: Context<AppEnv>): Promise<Response> => stream(services, c),
}));
