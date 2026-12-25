import { mediaNameOf } from "./media.js";
import type { WaMessageContent, WaRawMessage } from "./types.js";

/* A downloaded medium is saved under a name that says what it is, envelopes or not. */

const raw = (message: WaMessageContent): WaRawMessage => ({ key: { id: "M1" }, message });

test.each<[WaMessageContent, string | undefined]>([
    [{ documentMessage: { fileName: "invoice.pdf" } }, "invoice.pdf"],
    // The sender picks the name; it must not pick the directory.
    [{ documentMessage: { fileName: "a/../../../etc/cron.d/x" } }, "x"],
    [{ documentMessage: { fileName: "..\\..\\x.bat" } }, "x.bat"],
    [{ documentMessage: { mimetype: "application/pdf" } }, "document.pdf"],
    [{ audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } }, "voice.ogg"],
    [{ stickerMessage: {} }, "sticker.bin"],
    [{ ephemeralMessage: { message: { viewOnceMessageV2: { message: { videoMessage: { mimetype: "video/mp4" } } } } } }, "video.mp4"],
    [{ conversation: "just words" }, undefined],
])("%j is saved as %p", (message, name) => {
    expect(mediaNameOf(raw(message))).toBe(name);
});
