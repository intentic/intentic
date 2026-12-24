import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Over a real socket, with a client that offers permessage-deflate as every browser and ws do: a peer link is
// negotiated deflated and its frames arrive whole; a media socket's offer is dropped, so it stays raw. Probed under
// Node (__fixtures__/peer-deflate-probe.ts), the daemon's runtime: Bun's own `ws` never negotiates an extension at all.

const probe = fileURLToPath(new URL("__fixtures__/peer-deflate-probe.ts", import.meta.url));

interface Probed {
    readonly paths: Record<string, { extensions: string; whole: boolean }>;
    readonly bounds: Record<string, number[]>;
    readonly crowd: Record<string, number>;
}

// SAFETY: the probe prints exactly one JSON object of this shape and nothing else.
const {
    paths: probed,
    bounds,
    crowd,
} = JSON.parse(execFileSync("node", ["--conditions=@intentic/src", "--import", "tsx", probe], { encoding: "utf8", timeout: 60_000 })) as Probed;

test("a peer link is negotiated deflated; every other socket is served raw, whatever the client offers", () => {
    for (const path of ["/system/hosts/connect", "/system/runners/connect"]) {
        expect(probed[path]).toEqual({ extensions: "permessage-deflate", whole: true });
    }
    for (const path of ["/browser/view", "/speech/listen", "/system/hosts/connect/extra"]) {
        expect(probed[path]).toEqual({ extensions: "", whole: true });
    }
});

// The bounds are written into ws itself (message-bound.ts), so this is also what tells of a ws that moved them.
test("whoever has not proven whose they are sends a hello's worth and no more, deflated or not", () => {
    const TOO_BIG = 1009;
    const over = 1024 * 1024 + 1;
    expect(bounds).toEqual({
        stranger: [TOO_BIG],
        strangerRaw: [TOO_BIG],
        proven: [6, over],
        provenRaw: [6, over],
        mux: [4 * 1024 * 1024, TOO_BIG],
        media: [4 * 1024 * 1024 + 1],
    });
});

test("one caller holds so many sockets that have proven nothing, and one proven or gone makes room", () => {
    expect(crowd).toEqual({ opened: 64, turnedAway: 503, elsewhere: 101, afterOneProved: 101, fullAgain: 503, afterOneLeft: 101 });
});
