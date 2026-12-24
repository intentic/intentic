import { fillCommand, mediaUrl, mintMediaToken } from "./castd.js";

describe("the castd adapter's addressing", () => {
    it("fills a command's placeholders from the stage", () => {
        expect(
            fillCommand("castd --display {display} --socket {socket} --session {session} --key-file {keyfile} --max-size {width}x{height}", {
                display: ":201",
                socket: "/run/intentic/cast/s.sock",
                session: "s",
                keyFile: "/tmp/k",
                width: 1280,
                height: 880,
            }),
        ).toBe("castd --display :201 --socket /run/intentic/cast/s.sock --session s --key-file /tmp/k --max-size 1280x880");
    });

    it("mints the token castd's src/token.blood checks, matching its test vector", () => {
        expect(mintMediaToken(Buffer.from("castd-test-key"), "browser-own", 1_893_456_000_000, false)).toBe(
            "eyJzIjoiYnJvd3Nlci1vd24iLCJleHAiOjE4OTM0NTYwMDAwMDAsInJvIjpmYWxzZX0.YKTUvxiTZMF1qntsiKCawvxUDDzjYqLIgo9u7ovM2yU",
        );
    });

    it("opens /system/browser-media/<session>, with the token only when there is one", () => {
        expect(mediaUrl(4000, "own", "t0k=n")).toBe("ws://127.0.0.1:4000/system/browser-media/own?token=t0k%3Dn");
        expect(mediaUrl(4000, "own", undefined)).toBe("ws://127.0.0.1:4000/system/browser-media/own");
    });
});
