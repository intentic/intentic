import {
    decodeImagePixels,
    fakeInputRequest,
    getAtomNameRequest,
    getPropertyRequest,
    helloMessage,
    internAtomRequest,
    parseButtonHeld,
    parseDamageEvent,
    parseDisplay,
    parseErrorPacket,
    parseExtensionReply,
    parseGenericEvent,
    parseGeometryReply,
    parseGetAtomNameReply,
    parseGetPropertyReply,
    parseInternAtomReply,
    parseModifierMapping,
    parsePropertyNotifyEvent,
    parsePropertyU32List,
    parseRandrMonitorsReply,
    parseRandrVersionReply,
    parseSetupReply,
    parseTranslateCoordinatesReply,
    parseWmClass,
    randrGetMonitorsRequest,
    randrQueryVersionRequest,
    readXAuthorityCookie,
    rectsIntersect,
    sendClientMessageRequest,
    setupReplyLength,
    translateCoordinatesRequest,
    type VisualFormat,
    XINPUT_RAW_BUTTON_RELEASE,
    xinputHearReleasesRequest,
    XTEST_BUTTON_RELEASE,
} from "./x11-wire.js";

/* Pure X11 wire codec tests: display parsing, .Xauthority cookies, setup visual masks, pixel decoding across formats,
   and damage rectangle geometry. Runs everywhere without an X server. */

const beField = (value: Buffer | string): Buffer => {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
    const len = Buffer.alloc(2);
    len.writeUInt16BE(bytes.length, 0);
    return Buffer.concat([len, bytes]);
};

const xauthEntry = (family: number, address: string, display: string, name: string, data: Buffer): Buffer => {
    const fam = Buffer.alloc(2);
    fam.writeUInt16BE(family, 0);
    return Buffer.concat([fam, beField(address), beField(display), beField(name), beField(data)]);
};

test("parseDisplay accepts local, unix, IPv4 and bracketed IPv6 displays and rejects malformed ones", () => {
    expect(parseDisplay(":0")).toEqual({ host: undefined, number: 0, screen: 0 });
    expect(parseDisplay(":99.1")).toEqual({ host: undefined, number: 99, screen: 1 });
    expect(parseDisplay("unix:12")).toEqual({ host: undefined, number: 12, screen: 0 });
    expect(parseDisplay("127.0.0.1:10")).toEqual({ host: "127.0.0.1", number: 10, screen: 0 });
    expect(parseDisplay("[::1]:3.2")).toEqual({ host: "::1", number: 3, screen: 2 });
    expect(parseDisplay("")).toBeUndefined();
    expect(parseDisplay("no-colon")).toBeUndefined();
    expect(parseDisplay(":abc")).toBeUndefined();
    expect(parseDisplay(":60000")).toBeUndefined();
});

test("readXAuthorityCookie prefers a FamilyLocal entry for this host and falls back to any matching display cookie", () => {
    const otherCookie = Buffer.from([1, 2, 3, 4]);
    const hostCookie = Buffer.from([5, 6, 7, 8]);
    const wildCookie = Buffer.from([9, 10, 11, 12]);
    const file = Buffer.concat([
        xauthEntry(256, "other-host", "99", "MIT-MAGIC-COOKIE-1", otherCookie),
        xauthEntry(256, "my-host", "99", "XDM-AUTHORIZATION-1", Buffer.from([99])),
        xauthEntry(256, "my-host", "99", "MIT-MAGIC-COOKIE-1", hostCookie),
        xauthEntry(65_535, "", "", "MIT-MAGIC-COOKIE-1", wildCookie),
    ]);
    expect(readXAuthorityCookie(file, "my-host", 99)?.data).toEqual(hostCookie);
    expect(readXAuthorityCookie(file, "unknown-host", 99)?.data).toEqual(otherCookie);
    expect(readXAuthorityCookie(file, "unknown-host", 42)?.data).toEqual(wildCookie);
    // Truncated trailing entry does not discard earlier valid entries.
    const truncated = Buffer.concat([xauthEntry(256, "my-host", "7", "MIT-MAGIC-COOKIE-1", hostCookie), Buffer.from([0x01, 0x00, 0x00, 0x09, 0x41])]);
    expect(readXAuthorityCookie(truncated, "my-host", 7)?.data).toEqual(hostCookie);
});

test("helloMessage pads auth name and data to 4-byte boundaries", () => {
    const bare = helloMessage();
    expect(bare.length).toBe(12);
    expect(bare[0]).toBe(0x6c);
    expect(bare.readUInt16LE(2)).toBe(11);
    const withCookie = helloMessage({ name: Buffer.from("MIT-MAGIC-COOKIE-1"), data: Buffer.from([1, 2, 3, 4, 5]) });
    expect(withCookie.length % 4).toBe(0);
    expect(withCookie.readUInt16LE(6)).toBe(18);
    expect(withCookie.readUInt16LE(8)).toBe(5);
    expect(withCookie.length).toBe(12 + 20 + 8);
});

test("parseSetupReply extracts root, geometry, pixmap format and root visual RGB masks, and reports refusals", () => {
    const refused = Buffer.alloc(16);
    refused[0] = 0;
    refused[1] = 6;
    refused.writeUInt16LE(2, 6);
    refused.write("denied", 8, "ascii");
    expect(setupReplyLength(refused)).toBe(16);
    expect(() => parseSetupReply(refused, 0)).toThrow("X11 connection refused: denied");

    // Synthetic little-endian setup reply: 1 format (depth 24, 32 bpp), 1 screen with 1 depth and 1 visual (RGB masks).
    const vendor = Buffer.from("Test"); // 4 bytes, no pad
    const format = Buffer.alloc(8);
    format[0] = 24;
    format[1] = 32;
    format[2] = 32;
    const screen = Buffer.alloc(40);
    screen.writeUInt32LE(0x21f, 0);
    screen.writeUInt16LE(1280, 20);
    screen.writeUInt16LE(800, 22);
    screen.writeUInt32LE(0x21, 32); // rootVisual
    screen[38] = 24; // rootDepth
    screen[39] = 1; // numAllowedDepths
    const depth = Buffer.alloc(8);
    depth[0] = 24;
    depth.writeUInt16LE(1, 2); // 1 visual
    const visual = Buffer.alloc(24);
    visual.writeUInt32LE(0x21, 0);
    visual.writeUInt32LE(0x00ff0000, 8);
    visual.writeUInt32LE(0x0000ff00, 12);
    visual.writeUInt32LE(0x000000ff, 16);

    const body = Buffer.concat([Buffer.alloc(32), vendor, format, screen, depth, visual]);
    body.writeUInt32LE(0x00200000, 4); // idBase
    body.writeUInt32LE(0x001fffff, 8); // idMask
    body.writeUInt16LE(vendor.length, 16);
    body[20] = 1; // numRoots
    body[21] = 1; // numFormats
    body[22] = 0; // LSBFirst
    const head = Buffer.alloc(8);
    head[0] = 1;
    head.writeUInt16LE(body.length / 4, 6);
    const full = Buffer.concat([head, body]);
    expect(setupReplyLength(head)).toBe(full.length);
    expect(parseSetupReply(full, 0)).toEqual({
        idBase: 0x00200000,
        idMask: 0x001fffff,
        root: 0x21f,
        width: 1280,
        height: 800,
        format: { depth: 24, bitsPerPixel: 32, scanlinePad: 32, lsbFirst: true, redMask: 0xff0000, greenMask: 0x00ff00, blueMask: 0x0000ff },
    });
});

test("decodeImagePixels handles fast 32-bit BGRX, MSB RGBX and 16-bit RGB565 with scanline padding", () => {
    const bgrx: VisualFormat = { depth: 24, bitsPerPixel: 32, scanlinePad: 32, lsbFirst: true, redMask: 0xff0000, greenMask: 0x00ff00, blueMask: 0x0000ff };
    const decoded = decodeImagePixels(Buffer.from([0xff, 0x40, 0x20, 0x00, 0x10, 0x20, 0x30, 0xff]), 2, 1, bgrx);
    expect(decoded).toEqual({ width: 2, height: 1, data: new Uint8Array([0x20, 0x40, 0xff, 0x30, 0x20, 0x10]) });

    // Big-endian 32-bit RGBX
    const msb: VisualFormat = { depth: 24, bitsPerPixel: 32, scanlinePad: 32, lsbFirst: false, redMask: 0xff000000, greenMask: 0x00ff0000, blueMask: 0x0000ff00 };
    expect(decodeImagePixels(Buffer.from([0xaa, 0xbb, 0xcc, 0x00]), 1, 1, msb)?.data).toEqual(new Uint8Array([0xaa, 0xbb, 0xcc]));

    // 16-bit RGB565, width=1 (2 bytes + 2 bytes scanline pad = 4-byte stride), height=2: pure red then pure blue
    const rgb565: VisualFormat = { depth: 16, bitsPerPixel: 16, scanlinePad: 32, lsbFirst: true, redMask: 0xf800, greenMask: 0x07e0, blueMask: 0x001f };
    const raw16 = Buffer.alloc(8);
    raw16.writeUInt16LE(0xf800, 0);
    raw16.writeUInt16LE(0x001f, 4);
    expect(decodeImagePixels(raw16, 1, 2, rgb565)?.data).toEqual(new Uint8Array([255, 0, 0, 0, 0, 255]));

    // Short buffer returns undefined rather than reading out of bounds.
    expect(decodeImagePixels(Buffer.alloc(3), 2, 1, bgrx)).toBeUndefined();
});

test("reply/event decoders and rectsIntersect read wire fields accurately", () => {
    const ext = Buffer.alloc(32);
    ext[8] = 1;
    ext[9] = 143;
    ext[10] = 91;
    expect(parseExtensionReply(ext)).toEqual({ present: true, major: 143, firstEvent: 91 });

    const geom = Buffer.alloc(32);
    geom.writeInt16LE(-10, 12);
    geom.writeInt16LE(20, 14);
    geom.writeUInt16LE(1280, 16);
    geom.writeUInt16LE(800, 18);
    expect(parseGeometryReply(geom)).toEqual({ x: -10, y: 20, width: 1280, height: 800 });

    const err = Buffer.alloc(32);
    err[1] = 8;
    err.writeUInt16LE(42, 2);
    err.writeUInt32LE(0x21f, 4);
    err.writeUInt16LE(2, 8);
    err[10] = 73;
    expect(parseErrorPacket(err)).toEqual({ code: 8, seq: 42, value: 0x21f, minor: 2, major: 73 });

    const dmg = Buffer.alloc(32);
    dmg.writeUInt32LE(0x21f, 4);
    dmg.writeUInt32LE(0x200001, 8);
    dmg.writeInt16LE(10, 16);
    dmg.writeInt16LE(20, 18);
    dmg.writeUInt16LE(50, 20);
    dmg.writeUInt16LE(60, 22);
    expect(parseDamageEvent(dmg)).toEqual({ drawable: 0x21f, damage: 0x200001, area: { x: 10, y: 20, width: 50, height: 60 } });

    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 9, y: 9, width: 10, height: 10 })).toBe(true);
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
    expect(rectsIntersect({ x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(false);
});

test("EWMH and RandR 1.5 wire codecs encode and parse atoms, properties, coordinates, monitors and WM_CLASS", () => {
    const intern = internAtomRequest("_NET_CLIENT_LIST");
    expect([intern[0], intern.length % 4, intern.readUInt16LE(4)]).toEqual([16, 0, 16]);
    const atomReply = Buffer.alloc(32);
    atomReply.writeUInt32LE(321, 8);
    expect(parseInternAtomReply(atomReply)).toBe(321);

    const atomNameReq = getAtomNameRequest(321);
    expect([atomNameReq[0], atomNameReq.readUInt32LE(4)]).toEqual([17, 321]);
    const atomNameHead = Buffer.alloc(32);
    atomNameHead.writeUInt16LE(4, 8);
    expect(parseGetAtomNameReply(atomNameHead, Buffer.from("DP-1\0\0\0\0"))).toBe("DP-1");

    const propReq = getPropertyRequest(0x400, 321, 33, 64);
    expect([propReq[0], propReq.readUInt32LE(4), propReq.readUInt32LE(8), propReq.readUInt32LE(20)]).toEqual([20, 0x400, 321, 64]);
    const propHead = Buffer.alloc(32);
    propHead[1] = 32;
    propHead.writeUInt32LE(33, 8);
    propHead.writeUInt32LE(2, 16);
    const propBody = Buffer.alloc(8);
    propBody.writeUInt32LE(0x200001, 0);
    propBody.writeUInt32LE(0x200002, 4);
    expect(parsePropertyU32List(parseGetPropertyReply(propHead, propBody))).toEqual([0x200001, 0x200002]);

    const txReq = translateCoordinatesRequest(0x200001, 0x21f, 0, 0);
    expect([txReq[0], txReq.readUInt32LE(4), txReq.readUInt32LE(8)]).toEqual([40, 0x200001, 0x21f]);
    const txHead = Buffer.alloc(32);
    txHead[1] = 1;
    txHead.writeInt16LE(150, 12);
    txHead.writeInt16LE(-20, 14);
    expect(parseTranslateCoordinatesReply(txHead)).toEqual({ sameScreen: true, x: 150, y: -20 });

    const cm = sendClientMessageRequest(0x21f, 0x180000, 0x200001, 321, [2, 0, 0x200002, 0, 0]);
    expect([cm[0], cm.length, cm[12], cm[13], cm.readUInt32LE(16), cm.readUInt32LE(20), cm.readUInt32LE(24), cm.readUInt32LE(32)]).toEqual([
        25, 44, 33, 32, 0x200001, 321, 2, 0x200002,
    ]);

    const pn = Buffer.alloc(32);
    pn.writeUInt32LE(0x21f, 4);
    pn.writeUInt32LE(321, 8);
    pn[16] = 0;
    expect(parsePropertyNotifyEvent(pn)).toEqual({ window: 0x21f, atom: 321, deleted: false });

    const rrVerReq = randrQueryVersionRequest(140, 1, 5);
    expect([rrVerReq[0], rrVerReq[1], rrVerReq.readUInt32LE(4), rrVerReq.readUInt32LE(8)]).toEqual([140, 0, 1, 5]);
    const rrVerHead = Buffer.alloc(32);
    rrVerHead.writeUInt32LE(1, 8);
    rrVerHead.writeUInt32LE(6, 12);
    expect(parseRandrVersionReply(rrVerHead)).toEqual({ major: 1, minor: 6 });

    const rrMonReq = randrGetMonitorsRequest(140, 0x21f, true);
    expect([rrMonReq[0], rrMonReq[1], rrMonReq[8]]).toEqual([140, 42, 1]);
    const rrMonHead = Buffer.alloc(32);
    rrMonHead.writeUInt32LE(2, 12);
    const m1 = Buffer.alloc(28); // 24 + 1 output
    m1.writeUInt32LE(101, 0);
    m1[4] = 1; // primary
    m1.writeUInt16LE(1, 6);
    m1.writeInt16LE(0, 8);
    m1.writeInt16LE(0, 10);
    m1.writeUInt16LE(2560, 12);
    m1.writeUInt16LE(1440, 14);
    const m2 = Buffer.alloc(24); // 24 + 0 outputs
    m2.writeUInt32LE(102, 0);
    m2[4] = 0;
    m2.writeUInt16LE(0, 6);
    m2.writeInt16LE(2560, 8);
    m2.writeInt16LE(0, 10);
    m2.writeUInt16LE(1920, 12);
    m2.writeUInt16LE(1080, 14);
    expect(parseRandrMonitorsReply(rrMonHead, Buffer.concat([m1, m2]))).toEqual([
        { nameAtom: 101, primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 } },
        { nameAtom: 102, primary: false, bounds: { x: 2560, y: 0, width: 1920, height: 1080 } },
    ]);

    expect(parseWmClass(Buffer.from("code\0Code\0"))).toBe("Code");
    expect(parseWmClass(Buffer.from("7zfm.exe\x007zFM.exe\x00"))).toBe("7zFM.exe");
    expect(parseWmClass(Buffer.from("chromium-browser (/tmp/profile)\0Chromium-browser\0"))).toBe("Chromium-browser");
    expect(parseWmClass(Buffer.from("solo\0"))).toBe("solo");
    expect(parseWmClass(Buffer.alloc(0))).toBe("unknown");
});

test("a faked event carries how long the server waits before it", () => {
    const release = fakeInputRequest(132, XTEST_BUTTON_RELEASE, 1, 0x1234, 10, -5, 250);
    expect([release[0], release[1], release.readUInt16LE(2), release[4], release[5]]).toEqual([132, 2, 9, XTEST_BUTTON_RELEASE, 1]);
    expect([release.readUInt32LE(8), release.readUInt32LE(12), release.readInt16LE(24), release.readInt16LE(26)]).toEqual([250, 0x1234, 10, -5]);
});

test("a button is held where the left, the middle or the right one is down, and not for a key or the wheel", () => {
    const reply = (mask: number): Buffer => {
        const head = Buffer.alloc(32);
        head.writeUInt16LE(mask, 24);
        return head;
    };
    expect([0x0100, 0x0200, 0x0400, 0x0501].map((mask) => parseButtonHeld(reply(mask)))).toEqual([true, true, true, true]);
    // Shift with Num Lock, and the wheel turned either way.
    expect([0x0000, 0x0011, 0x0800, 0x1000].map((mask) => parseButtonHeld(reply(mask)))).toEqual([false, false, false, false]);
});

test("a button let go of is asked for by its bit in the mask, and known by its extension and its number", () => {
    const hear = xinputHearReleasesRequest(131, 0x1234, true);
    expect([hear[0], hear[1], hear.readUInt16LE(2), hear.readUInt32LE(4), hear.readUInt16LE(8)]).toEqual([131, 46, hear.length / 4, 0x1234, 1]);
    expect([...hear.subarray(16)]).toEqual([0, 0, 1, 0]);
    expect([...xinputHearReleasesRequest(131, 0x1234, false).subarray(16)]).toEqual([0, 0, 0, 0]);
    const event = Buffer.alloc(32);
    event[0] = 35;
    event[1] = 131;
    event.writeUInt16LE(XINPUT_RAW_BUTTON_RELEASE, 8);
    expect(parseGenericEvent(event)).toEqual({ extension: 131, kind: XINPUT_RAW_BUTTON_RELEASE });
});

test("each modifier is the first key its row names, and 0 where the keyboard has none", () => {
    const head = Buffer.alloc(32);
    head[1] = 2; // keycodes per modifier
    //                       Shift   Lock   Control Mod1   Mod2   Mod3  Mod4   Mod5
    const body = Buffer.from([50, 62, 66, 0, 0, 105, 64, 0, 77, 0, 0, 0, 0, 0, 92, 0]);
    expect(parseModifierMapping(head, body)).toEqual({ shift: 50, ctrl: 105, alt: 64, super: 0 });
});
