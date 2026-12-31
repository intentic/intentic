import type { Pixels } from "../png.js";
import type { Rect } from "../types.js";

/* X11 ON THE WIRE: connection setup, .Xauthority cookies, requests, replies, events and pixel decoding, for x11.ts.
   Pure protocol codec with no I/O, matching the style of dbus-wire.ts so desktop-automation stays free of native
   modules and external C helpers and runs inside a single-file binary. Always little-endian ('l'), protocol 11.0. */

export interface DisplayAddress {
    // Undefined for a local display (:N, :N.S, unix:N); hostname/IP for a TCP display.
    readonly host: string | undefined;
    readonly number: number;
    readonly screen: number;
}

const DIGITS = /^\d{1,5}$/u;

export const parseDisplay = (name: string): DisplayAddress | undefined => {
    const colon = name.lastIndexOf(":");
    if (colon < 0) {
        return undefined;
    }
    const rawHost = name.slice(0, colon);
    const rest = name.slice(colon + 1);
    const dot = rest.indexOf(".");
    const numText = dot < 0 ? rest : rest.slice(0, dot);
    const screenText = dot < 0 ? "0" : rest.slice(dot + 1);
    if (!DIGITS.test(numText) || !DIGITS.test(screenText)) {
        return undefined;
    }
    const number = Number(numText);
    const screen = Number(screenText);
    if (number > 65_535 - 6_000 || screen > 255) {
        return undefined;
    }
    const bare = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    const host = bare === "" || bare === "unix" ? undefined : bare;
    return { host, number, screen };
};

export interface XAuthCookie {
    readonly name: Buffer;
    readonly data: Buffer;
}

const MIT_MAGIC_COOKIE = "MIT-MAGIC-COOKIE-1";
const FAMILY_LOCAL = 256;

const readBeField = (file: Buffer, at: number): { readonly value: Buffer; readonly next: number } | undefined => {
    if (at + 2 > file.length) {
        return undefined;
    }
    const len = file.readUInt16BE(at);
    const from = at + 2;
    if (from + len > file.length) {
        return undefined;
    }
    return { value: file.subarray(from, from + len), next: from + len };
};

// Reads the MIT-MAGIC-COOKIE-1 entry for `displayNumber` on `host`: an entry matching this host's FamilyLocal wins
// first, else the first entry for that display number (or any display, empty number).
export const readXAuthorityCookie = (file: Buffer, host: string, displayNumber: number): XAuthCookie | undefined => {
    const wanted = String(displayNumber);
    let fallback: XAuthCookie | undefined;
    let at = 0;
    while (at + 2 <= file.length) {
        const family = file.readUInt16BE(at);
        at += 2;
        const address = readBeField(file, at);
        const display = address === undefined ? undefined : readBeField(file, address.next);
        const name = display === undefined ? undefined : readBeField(file, display.next);
        const data = name === undefined ? undefined : readBeField(file, name.next);
        if (address === undefined || display === undefined || name === undefined || data === undefined) {
            break;
        }
        at = data.next;
        const displayText = display.value.toString("utf8");
        if (name.value.toString("latin1") !== MIT_MAGIC_COOKIE || (displayText !== "" && displayText !== wanted)) {
            continue;
        }
        const cookie: XAuthCookie = { name: Buffer.from(name.value), data: Buffer.from(data.value) };
        if (family === FAMILY_LOCAL && address.value.toString("utf8") === host) {
            return cookie;
        }
        fallback ??= cookie;
    }
    return fallback;
};

const pad4 = (length: number): number => (4 - (length & 3)) & 3;

export const helloMessage = (cookie?: XAuthCookie): Buffer => {
    const name = cookie?.name ?? Buffer.alloc(0);
    const data = cookie?.data ?? Buffer.alloc(0);
    const namePad = pad4(name.length);
    const dataPad = pad4(data.length);
    const out = Buffer.alloc(12 + name.length + namePad + data.length + dataPad);
    out[0] = 0x6c; // 'l' = LSBFirst
    out.writeUInt16LE(11, 2);
    out.writeUInt16LE(0, 4);
    out.writeUInt16LE(name.length, 6);
    out.writeUInt16LE(data.length, 8);
    name.copy(out, 12);
    data.copy(out, 12 + name.length + namePad);
    return out;
};

export interface VisualFormat {
    readonly depth: number;
    readonly bitsPerPixel: number;
    readonly scanlinePad: number;
    readonly lsbFirst: boolean;
    readonly redMask: number;
    readonly greenMask: number;
    readonly blueMask: number;
}

export interface X11Setup {
    readonly idBase: number;
    readonly idMask: number;
    readonly root: number;
    readonly width: number;
    readonly height: number;
    readonly format: VisualFormat;
}

export const setupReplyLength = (head: Buffer): number => 8 + head.readUInt16LE(6) * 4;

interface ParsedScreen {
    readonly root: number;
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly redMask: number;
    readonly greenMask: number;
    readonly blueMask: number;
    readonly next: number;
}

const parseScreen = (reply: Buffer, start: number): ParsedScreen => {
    if (start + 40 > reply.length) {
        throw new Error("X11 setup reply ended inside screen header.");
    }
    const root = reply.readUInt32LE(start);
    const width = reply.readUInt16LE(start + 20);
    const height = reply.readUInt16LE(start + 22);
    const rootVisual = reply.readUInt32LE(start + 32);
    const depth = reply[start + 38] ?? 0;
    const allowedDepths = reply[start + 39] ?? 0;
    let at = start + 40;
    let redMask = 0xff0000;
    let greenMask = 0x00ff00;
    let blueMask = 0x0000ff;
    for (let d = 0; d < allowedDepths; d += 1) {
        if (at + 8 > reply.length) {
            throw new Error("X11 setup reply ended inside depth list.");
        }
        const visuals = reply.readUInt16LE(at + 2);
        at += 8;
        if (at + visuals * 24 > reply.length) {
            throw new Error("X11 setup reply ended inside visual list.");
        }
        for (let v = 0; v < visuals; v += 1) {
            if (reply.readUInt32LE(at) === rootVisual) {
                redMask = reply.readUInt32LE(at + 8);
                greenMask = reply.readUInt32LE(at + 12);
                blueMask = reply.readUInt32LE(at + 16);
            }
            at += 24;
        }
    }
    return { root, width, height, depth, redMask, greenMask, blueMask, next: at };
};

export const parseSetupReply = (reply: Buffer, screenIndex: number): X11Setup => {
    if (reply.length < 8) {
        throw new Error("X11 setup reply is too short.");
    }
    const status = reply[0] ?? 0;
    if (status !== 1) {
        const reasonLen = status === 0 ? (reply[1] ?? 0) : reply.length - 8;
        const reason = reply.subarray(8, Math.min(reply.length, 8 + reasonLen)).toString("utf8").trim();
        throw new Error(`X11 connection refused: ${reason === "" ? `status ${status}` : reason}`);
    }
    if (reply.length < 40) {
        throw new Error("X11 setup reply is truncated.");
    }
    const idBase = reply.readUInt32LE(12);
    const idMask = reply.readUInt32LE(16);
    const vendorLen = reply.readUInt16LE(24);
    const numRoots = reply[28] ?? 0;
    const numFormats = reply[29] ?? 0;
    const lsbFirst = (reply[30] ?? 0) === 0;
    if (idMask === 0 || numRoots === 0) {
        throw new Error("X11 setup reply carries no usable screen or id mask.");
    }
    let at = 40 + vendorLen + pad4(vendorLen);
    if (at + numFormats * 8 > reply.length) {
        throw new Error("X11 setup reply ended inside pixmap formats.");
    }
    const formats: { readonly depth: number; readonly bpp: number; readonly pad: number }[] = [];
    for (let i = 0; i < numFormats; i += 1) {
        formats.push({ depth: reply[at] ?? 0, bpp: reply[at + 1] ?? 0, pad: reply[at + 2] ?? 32 });
        at += 8;
    }
    const wanted = Math.min(screenIndex, numRoots - 1);
    let chosen: ParsedScreen | undefined;
    for (let s = 0; s < numRoots; s += 1) {
        const parsed = parseScreen(reply, at);
        at = parsed.next;
        if (s === wanted) {
            chosen = parsed;
        }
    }
    if (chosen === undefined) {
        throw new Error(`X11 display has no screen ${screenIndex}.`);
    }
    const matched = formats.find((entry) => entry.depth === chosen.depth);
    return {
        idBase,
        idMask,
        root: chosen.root,
        width: chosen.width,
        height: chosen.height,
        format: {
            depth: chosen.depth,
            bitsPerPixel: matched?.bpp ?? 32,
            scanlinePad: matched?.pad ?? 32,
            lsbFirst,
            redMask: chosen.redMask,
            greenMask: chosen.greenMask,
            blueMask: chosen.blueMask,
        },
    };
};

// --- Requests ----------------------------------------------------------------------------------------------------------

export const XTEST_BUTTON_PRESS = 4;
export const XTEST_BUTTON_RELEASE = 5;
export const XTEST_MOTION = 6;
// DamageReportRawRectangles: emits a DamageNotify for every draw operation with its exact rectangle; needs no subtract.
export const DAMAGE_REPORT_RAW_RECTANGLES = 0;

export const queryExtensionRequest = (name: string): Buffer => {
    const encoded = Buffer.from(name, "ascii");
    const length = 8 + encoded.length + pad4(encoded.length);
    const req = Buffer.alloc(length);
    req[0] = 98;
    req.writeUInt16LE(length / 4, 2);
    req.writeUInt16LE(encoded.length, 4);
    encoded.copy(req, 8);
    return req;
};

export const getGeometryRequest = (drawable: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = 14;
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(drawable >>> 0, 4);
    return req;
};

// Four-byte round-trip request used as an XSync barrier so prior fire-and-forget requests have executed on the server.
export const getInputFocusRequest = (): Buffer => {
    const req = Buffer.alloc(4);
    req[0] = 43;
    req.writeUInt16LE(1, 2);
    return req;
};

export const getImageRequest = (drawable: number, x: number, y: number, width: number, height: number): Buffer => {
    const req = Buffer.alloc(20);
    req[0] = 73;
    req[1] = 2; // ZPixmap
    req.writeUInt16LE(5, 2);
    req.writeUInt32LE(drawable >>> 0, 4);
    req.writeInt16LE(x, 8);
    req.writeInt16LE(y, 10);
    req.writeUInt16LE(width, 12);
    req.writeUInt16LE(height, 14);
    req.writeUInt32LE(0xffff_ffff, 16);
    return req;
};

export const fakeInputRequest = (xtestMajor: number, kind: number, detail: number, root: number, x: number, y: number): Buffer => {
    const req = Buffer.alloc(36);
    req[0] = xtestMajor;
    req[1] = 2; // XTestFakeInput
    req.writeUInt16LE(9, 2);
    req[4] = kind;
    req[5] = detail;
    req.writeUInt32LE(root >>> 0, 12);
    req.writeInt16LE(x, 24);
    req.writeInt16LE(y, 26);
    return req;
};

export const damageQueryVersionRequest = (damageMajor: number, major: number, minor: number): Buffer => {
    const req = Buffer.alloc(12);
    req[0] = damageMajor;
    req[1] = 0; // DamageQueryVersion
    req.writeUInt16LE(3, 2);
    req.writeUInt32LE(major >>> 0, 4);
    req.writeUInt32LE(minor >>> 0, 8);
    return req;
};

export const damageCreateRequest = (damageMajor: number, damageId: number, drawable: number, level: number = DAMAGE_REPORT_RAW_RECTANGLES): Buffer => {
    const req = Buffer.alloc(16);
    req[0] = damageMajor;
    req[1] = 1; // DamageCreate
    req.writeUInt16LE(4, 2);
    req.writeUInt32LE(damageId >>> 0, 4);
    req.writeUInt32LE(drawable >>> 0, 8);
    req[12] = level;
    return req;
};

export const damageDestroyRequest = (damageMajor: number, damageId: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = damageMajor;
    req[1] = 2; // DamageDestroy
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(damageId >>> 0, 4);
    return req;
};

// --- Replies and events ------------------------------------------------------------------------------------------------

export interface ExtensionInfo {
    readonly present: boolean;
    readonly major: number;
    readonly firstEvent: number;
}

export const parseExtensionReply = (reply: Buffer): ExtensionInfo => ({
    present: (reply[8] ?? 0) !== 0,
    major: reply[9] ?? 0,
    firstEvent: reply[10] ?? 0,
});

export const parseGeometryReply = (reply: Buffer): Rect => ({
    x: reply.readInt16LE(12),
    y: reply.readInt16LE(14),
    width: reply.readUInt16LE(16),
    height: reply.readUInt16LE(18),
});

export interface X11ErrorPacket {
    readonly code: number;
    readonly seq: number;
    readonly value: number;
    readonly minor: number;
    readonly major: number;
}

export const parseErrorPacket = (packet: Buffer): X11ErrorPacket => ({
    code: packet[1] ?? 0,
    seq: packet.readUInt16LE(2),
    value: packet.readUInt32LE(4),
    minor: packet.readUInt16LE(8),
    major: packet[10] ?? 0,
});

export interface DamageEvent {
    readonly drawable: number;
    readonly damage: number;
    readonly area: Rect;
}

export const parseDamageEvent = (packet: Buffer): DamageEvent => ({
    drawable: packet.readUInt32LE(4),
    damage: packet.readUInt32LE(8),
    area: {
        x: packet.readInt16LE(16),
        y: packet.readInt16LE(18),
        width: packet.readUInt16LE(20),
        height: packet.readUInt16LE(22),
    },
});

export const rectsIntersect = (a: Rect, b: Rect): boolean =>
    a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

// --- Pixel decoding ----------------------------------------------------------------------------------------------------

interface ChannelShift {
    readonly shift: number;
    readonly mask: number;
    readonly span: number;
}

const channelOf = (mask: number): ChannelShift => {
    if (mask === 0) {
        return { shift: 0, mask: 0, span: 1 };
    }
    let bits = mask >>> 0;
    let shift = 0;
    while ((bits & 1) === 0) {
        bits >>>= 1;
        shift += 1;
    }
    return { shift, mask: mask >>> 0, span: bits };
};

const scaleChannel = (pixel: number, channel: ChannelShift): number => {
    if (channel.mask === 0) {
        return 0;
    }
    const raw = (pixel & channel.mask) >>> channel.shift;
    return channel.span === 255 ? raw : Math.round((raw * 255) / channel.span);
};

const readPixel = (raw: Buffer, at: number, bytes: number, lsbFirst: boolean): number => {
    if (bytes === 4) {
        return lsbFirst ? raw.readUInt32LE(at) : raw.readUInt32BE(at);
    }
    if (bytes === 2) {
        return lsbFirst ? raw.readUInt16LE(at) : raw.readUInt16BE(at);
    }
    const b0 = raw[at] ?? 0;
    const b1 = raw[at + 1] ?? 0;
    const b2 = raw[at + 2] ?? 0;
    return lsbFirst ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
};

// Decodes a ZPixmap GetImage body into packed 8-bit RGB Pixels. Returns undefined for unsupported pixel layouts.
export const decodeImagePixels = (raw: Buffer, width: number, height: number, format: VisualFormat): Pixels | undefined => {
    const { bitsPerPixel, scanlinePad, lsbFirst, redMask, greenMask, blueMask } = format;
    if (width <= 0 || height <= 0 || (bitsPerPixel !== 16 && bitsPerPixel !== 24 && bitsPerPixel !== 32)) {
        return undefined;
    }
    const padBits = scanlinePad === 8 || scanlinePad === 16 || scanlinePad === 32 ? scanlinePad : 32;
    const rowStride = Math.ceil((width * bitsPerPixel) / padBits) * (padBits / 8);
    if (raw.length < rowStride * height) {
        return undefined;
    }
    const out = new Uint8Array(width * height * 3);
    // Standard 32-bit little-endian BGRX (Xvfb, Xorg, XWayland on x64/arm64): tight loop with zero per-pixel dispatch.
    if (bitsPerPixel === 32 && lsbFirst && redMask === 0xff0000 && greenMask === 0x00ff00 && blueMask === 0x0000ff && rowStride === width * 4) {
        const total = width * height * 4;
        for (let src = 0, dst = 0; src < total; src += 4, dst += 3) {
            out[dst] = raw[src + 2] ?? 0;
            out[dst + 1] = raw[src + 1] ?? 0;
            out[dst + 2] = raw[src] ?? 0;
        }
        return { width, height, data: out };
    }
    const bytes = bitsPerPixel / 8;
    const red = channelOf(redMask);
    const green = channelOf(greenMask);
    const blue = channelOf(blueMask);
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * rowStride;
        const dstRow = y * width * 3;
        for (let x = 0; x < width; x += 1) {
            const pixel = readPixel(raw, rowStart + x * bytes, bytes, lsbFirst);
            const dst = dstRow + x * 3;
            out[dst] = scaleChannel(pixel, red);
            out[dst + 1] = scaleChannel(pixel, green);
            out[dst + 2] = scaleChannel(pixel, blue);
        }
    }
    return { width, height, data: out };
};
