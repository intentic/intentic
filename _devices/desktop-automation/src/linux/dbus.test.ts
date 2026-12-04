import { type DBusScalar, type DBusValue, decodeMessage, encodeMessage, marshal, MessageType, parseSignature, unmarshal, Variant } from "./dbus-wire.js";
import { externalAuthLine, sessionBusPath, signalRule } from "./dbus.js";

/* The D-Bus wire format the Remote Desktop portal is spoken in: what goes out must be laid out byte for byte as the
   spec says (a bus drops a connection over one misaligned value), and what comes back must read whatever its order. */

test("basic values are aligned to their own size from the start of the body", () => {
    // y at 0, pad to 4, u at 4, pad to 8, t at 8, then s: length at 16, bytes, NUL.
    const bytes = marshal("yuts", [7, 0x01020304, 5n, "hi"]);
    expect([...bytes]).toEqual([7, 0, 0, 0, 4, 3, 2, 1, 5, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0x68, 0x69, 0]);
});

test("an array's length counts its elements, not the padding before the first", () => {
    // u length, then pad to 8 for the struct elements, then two (ii) structs.
    const bytes = marshal("a(ii)", [
        [
            [1, 2],
            [3, 4],
        ],
    ]);
    expect(bytes.readUInt32LE(0)).toBe(16);
    expect(bytes.length).toBe(8 + 16);
    expect(unmarshal("a(ii)", bytes)).toEqual([
        [
            [1, 2],
            [3, 4],
        ],
    ]);
});

test("the portal's option dictionaries and results go round", () => {
    const options = new Map([
        ["handle_token", new Variant("s", "intentic1")],
        ["types", new Variant("u", 3)],
        ["persist_mode", new Variant("u", 2)],
        ["multiple", new Variant("b", true)],
    ]);
    const bytes = marshal("oa{sv}", ["/org/freedesktop/portal/desktop/session/1_2/x", options]);
    const [path, read] = unmarshal("oa{sv}", bytes);
    expect(path).toBe("/org/freedesktop/portal/desktop/session/1_2/x");
    expect(read).toEqual(new Map<DBusScalar, DBusValue>([["handle_token", "intentic1"], ["types", 3], ["persist_mode", 2], ["multiple", true]]));
});

test("a Start result's streams read as nested lists and maps", () => {
    const streams = [[44, new Map([["position", new Variant("(ii)", [0, 0])], ["size", new Variant("(ii)", [1600, 900])]])]];
    const results = new Map([
        ["streams", new Variant("a(ua{sv})", streams)],
        ["restore_token", new Variant("s", "abc")],
        ["devices", new Variant("u", 3)],
    ]);
    const [code, read] = unmarshal("ua{sv}", marshal("ua{sv}", [0, results]));
    expect(code).toBe(0);
    expect(read).toEqual(
        new Map<DBusScalar, DBusValue>([
            [
                "streams",
                [
                    [
                        44,
                        new Map([
                            ["position", [0, 0]],
                            ["size", [1600, 900]],
                        ]),
                    ],
                ],
            ],
            ["restore_token", "abc"],
            ["devices", 3],
        ]),
    );
});

test("signed, floating and big values keep their sign and precision", () => {
    const bytes = marshal("ndxi", [-2, 812.25, -9007199254740993n, -5]);
    expect(unmarshal("ndxi", bytes)).toEqual([-2, 812.25, -9007199254740993n, -5]);
});

test("a value of the wrong kind for its slot is refused, not written as garbage", () => {
    expect(() => marshal("s", [5])).toThrow(/needs a string/);
    expect(() => marshal("v", ["bare"])).toThrow(/Variant/);
    expect(() => marshal("a{sv}", [["not", "a map"]])).toThrow(/Map/);
    expect(() => marshal("u", [])).toThrow(/wants 1 values/);
    expect(() => parseSignature("a{s}")).toThrow(/malformed/);
    expect(() => parseSignature("(i")).toThrow(/ends early/);
});

test("a message goes out with its header fields and comes back the same", () => {
    const sent = encodeMessage({
        type: MessageType.call,
        flags: 0,
        serial: 7,
        destination: "org.freedesktop.portal.Desktop",
        path: "/org/freedesktop/portal/desktop",
        interface: "org.freedesktop.portal.RemoteDesktop",
        member: "NotifyPointerMotionAbsolute",
        signature: "oa{sv}udd",
        body: ["/s", new Map(), 44, 100.5, 200],
    });
    expect(sent[0]).toBe(0x6c);
    expect(sent.length % 8).toBe(0);
    const decoded = decodeMessage(sent);
    expect(decoded?.length).toBe(sent.length);
    expect(decoded?.message).toMatchObject({
        type: MessageType.call,
        serial: 7,
        member: "NotifyPointerMotionAbsolute",
        interface: "org.freedesktop.portal.RemoteDesktop",
        signature: "oa{sv}udd",
        body: ["/s", new Map(), 44, 100.5, 200],
    });
});

test("a message that has not all arrived waits, and two in one chunk read one at a time", () => {
    const one = encodeMessage({ type: MessageType.signal, flags: 0, serial: 1, path: "/a", interface: "x.Y", member: "Closed", signature: "a{sv}", body: [new Map()] });
    const two = encodeMessage({ type: MessageType.reply, flags: 0, serial: 2, replySerial: 9, signature: "s", body: ["ok"] });
    expect(decodeMessage(one.subarray(0, one.length - 1))).toBeUndefined();
    const both = Buffer.concat([one, two]);
    const first = decodeMessage(both);
    expect(first?.message.member).toBe("Closed");
    const second = decodeMessage(both.subarray(first?.length ?? 0));
    expect(second?.message).toMatchObject({ type: MessageType.reply, replySerial: 9, body: ["ok"] });
});

test("a big-endian message reads as well as a little-endian one", () => {
    // A reply, serial 3, replying to 5, body "s" = "ok", laid out by hand in big-endian order.
    const fields = Buffer.from([
        // array length (filled below), then field 5 REPLY_SERIAL as (y v) with signature "u"
        0, 0, 0, 0, 5, 1, 0x75, 0, 0, 0, 0, 5,
        // field 8 SIGNATURE, padded to 8 first: offset 16+8=24 is aligned
        8, 1, 0x67, 0, 1, 0x73, 0,
    ]);
    fields.writeUInt32BE(fields.length - 4, 0);
    const header = Buffer.concat([Buffer.from([0x42, 2, 0, 1]), Buffer.alloc(8), fields]);
    const body = Buffer.from([0, 0, 0, 2, 0x6f, 0x6b, 0]);
    header.writeUInt32BE(body.length, 4);
    header.writeUInt32BE(3, 8);
    const padded = Buffer.concat([header, Buffer.alloc((8 - (header.length % 8)) % 8), body]);
    expect(decodeMessage(padded)?.message).toMatchObject({ type: 2, serial: 3, replySerial: 5, signature: "s", body: ["ok"] });
});

test("the session bus is found where its address says, or where systemd puts it", () => {
    expect(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" })).toBe("/run/user/1000/bus");
    expect(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "unix:abstract=/tmp/dbus-XYZ,guid=1234" })).toBe("\0/tmp/dbus-XYZ");
    expect(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "tcp:host=x,port=1;unix:path=/tmp/a%20b" })).toBe("/tmp/a b");
    expect(sessionBusPath({ XDG_RUNTIME_DIR: "/nonexistent-runtime" })).toBeUndefined();
});

test("EXTERNAL authentication offers the uid as hex-encoded digits", () => {
    expect(externalAuthLine(1000)).toBe("AUTH EXTERNAL 31303030\r\n");
});

test("a match rule names only what it matches on", () => {
    expect(signalRule({ interface: "org.freedesktop.portal.Request", member: "Response", path: "/r/1" })).toBe(
        "type='signal',interface='org.freedesktop.portal.Request',member='Response',path='/r/1'",
    );
});
