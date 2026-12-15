import { z } from "zod";

/* ONE WEBSOCKET FOR A WINDOW'S LIVE STREAMS AND CHATTY CALLS, WHERE THE BROWSER REACHES THE SANDBOX OVER HTTP/1.1
(2026-12-15). On plain HTTP loopback (and in a WebKit engine on the certified loopback name) a browser opens at most six
connections to an origin, and every `/events` and `/agent/attach` stream held one for its whole life while the window's
reads (some 500 a minute) queued on what was left. A WebSocket comes from a pool of its own (Chromium's
`client_socket_pool_manager.cc`: 255 per host for WebSockets beside the 6 for everything else; libsoup steals the
connection out of its per-host count once the handshake is done), so the editor opens one per window and carries its
streams and its JSON calls on it as channels, and the six are left to uploads, downloads and what this does not carry.

Each channel is one HTTP request the daemon runs through its own app, exactly as it would have arrived: the same auth,
scope checks, turn proof and replay cursor, read off the same headers and body. Its answer comes back as a head (status,
headers), its body in binary frames, and an end. Text frames are JSON (`MuxClientMessage`, `MuxServerMessage`); a binary
frame is the channel's id, 4 bytes big-endian, then up to MUX_FRAME_BYTES of its body. Wherever HTTP multiplexes (h2,
h3) none of this is opened. */

// Where the socket opens, on the daemon's own host; a door, since a browser cannot send a bearer on an upgrade: each
// channel carries the call's own.
export const STREAM_MUX_PATH = "/system/mux";
export const STREAM_MUX_ROUTE = `GET ${STREAM_MUX_PATH}` as const;

// Channels one socket may hold open at once; a window following every agent of a large fleet stays well under it.
export const MUX_MAX_CHANNELS = 256;

// The longest body a carried call may send; anything longer (an upload, a pasted file) goes over HTTP.
export const MUX_MAX_REQUEST_BODY = 256 * 1024;

// The most of a body one binary frame carries, so one long answer never holds the socket for long.
export const MUX_FRAME_BYTES = 64 * 1024;

// How often the daemon says it is there on an otherwise quiet socket; a socket silent for three of these is dead.
export const MUX_TICK_MS = 15_000;

// Set (to `refused`) on a head the daemon answers itself for a call it will not carry (a door, a bulk transfer, a stream
// other than `/events` and `/agent/attach`, too many channels): the caller sends that call over HTTP instead.
export const MUX_REFUSED_HEADER = "x-intentic-mux";

const ChannelIdSchema = z.number().int().min(1).max(0x7f_ff_ff_ff);
const HeadersSchema = z.array(z.tuple([z.string().max(256), z.string().max(16 * 1024)])).max(128);

export const MuxClientMessageSchema = z.discriminatedUnion("op", [
    // One call: its method, its path with the query, its headers as the browser would have sent them, its body as text.
    z.object({
        op: z.literal("open"),
        id: ChannelIdSchema,
        method: z.enum(["GET", "POST", "PUT", "DELETE"]),
        path: z.string().min(1).max(8 * 1024),
        headers: HeadersSchema,
        body: z.string().max(MUX_MAX_REQUEST_BODY).optional(),
    }),
    // The caller stopped listening (an abort, a stream it closed): the daemon cancels the call as a dropped request.
    z.object({ op: z.literal("cancel"), id: ChannelIdSchema }),
]);
export type MuxClientMessage = z.infer<typeof MuxClientMessageSchema>;

export const MuxServerMessageSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("head"), id: ChannelIdSchema, status: z.number().int().min(200).max(599), headers: HeadersSchema }),
    // The body is whole; `error` when it broke off instead, which the reader reads as a dropped connection.
    z.object({ op: z.literal("end"), id: ChannelIdSchema, error: z.string().max(1024).optional() }),
    z.object({ op: z.literal("tick") }),
]);
export type MuxServerMessage = z.infer<typeof MuxServerMessageSchema>;

/** A binary frame: `payload` for channel `id`. */
export const muxDataFrame = (id: number, payload: Uint8Array): Uint8Array => {
    const frame = new Uint8Array(4 + payload.byteLength);
    new DataView(frame.buffer).setUint32(0, id);
    frame.set(payload, 4);
    return frame;
};

/** A binary frame's channel and payload, or undefined for one too short to name a channel. */
export const readMuxDataFrame = (frame: Uint8Array): { readonly id: number; readonly payload: Uint8Array } | undefined =>
    frame.byteLength < 4
        ? undefined
        : { id: new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0), payload: frame.subarray(4) };
