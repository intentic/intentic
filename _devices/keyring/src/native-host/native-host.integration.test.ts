import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYRING_NATIVE_BROWSER_STATUS } from "@intentic/sandbox-contract/schemas/keyring-native";
import { KeyringUnavailable } from "../client.js";
import type { KeyringRequest } from "../protocol.js";
import { readBrowserStatuses, recordBrowserStatus } from "./browser-status.js";
import { encodeNativeMessage, NativeFrames } from "./framing.js";
import { type Ask, runNativeHost } from "./native-host.js";
import { type Harness, keyringHarness, TEST_PASSPHRASE } from "../testing.js";

// The host as the browser drives it: framed messages in, framed answers out, and the browser's word on saving kept in
// a file of a temporary keyring folder.

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "native-host-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const frame = (message: unknown): Buffer => {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    return Buffer.concat([head, body]);
};

// A real keyring core, set up and remembering from browsers; `asked` keeps every op it was asked.
const keyring = async (asked: KeyringRequest[] = []): Promise<Ask> => {
    const h: Harness = keyringHarness([]);
    await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
    await h.keyring.handle({ op: "set-settings", patch: { remember: { browser: true } } });
    // SAFETY: `handle` answers each request with that op's own response; its signature only widens it to the union.
    return async (request) => {
        asked.push(request);
        return (await h.keyring.handle(request)) as never;
    };
};

const down: Ask = async () => {
    throw new KeyringUnavailable("Passwords is not running.");
};

const run = async (messages: readonly unknown[], ask?: Ask, now = (): number => 1_000): Promise<unknown[]> => {
    const frames = new NativeFrames();
    const answers: unknown[] = [];
    await runNativeHost({
        input: (async function* () {
            for (const message of messages) {
                yield frame(message);
            }
        })(),
        write: (bytes) => {
            for (const text of frames.push(bytes)) {
                answers.push(JSON.parse(text));
            }
        },
        ask: ask ?? (await keyring()),
        statusFile: join(dir, "browsers.json"),
        now,
    });
    return answers;
};

test("a plain hello is answered with what the host understands, and keeps nothing", async () => {
    const [answer] = await run([{ type: "hello", id: "a", browser: "Brave" }]);
    expect(answer).toMatchObject({ type: "hello", id: "a", ok: true, remember: true, features: [KEYRING_NATIVE_BROWSER_STATUS] });
    expect(await readBrowserStatuses(join(dir, "browsers.json"))).toEqual([]);
});

test("a hello with the browser's status keeps one row per browser, never more than names, versions and times", async () => {
    await run([{ type: "hello", id: "a", browser: "Brave", capturing: false, extension: "1.465.0" }], undefined, () => 1_000);
    await run([{ type: "hello", id: "b", browser: "Chrome", capturing: false, off: true }], undefined, () => 2_000);
    await run([{ type: "hello", id: "c", browser: "Brave", capturing: true, extension: "1.466.0" }], undefined, () => 3_000);
    expect(await readBrowserStatuses(join(dir, "browsers.json"))).toEqual([
        { name: "Brave", extension: "capturing", version: "1.466.0", seenAt: 3_000 },
        { name: "Chrome", extension: "off", seenAt: 2_000 },
    ]);
    const text = await readFile(join(dir, "browsers.json"), "utf8");
    expect(text).not.toContain("github");
    expect(Object.keys(JSON.parse(text))).toEqual(["browsers"]);
});

test("lacking all-sites access or the switch reads as needing permission", async () => {
    await run([{ type: "hello", id: "a", browser: "Edge", capturing: false }]);
    expect(await readBrowserStatuses(join(dir, "browsers.json"))).toEqual([{ name: "Edge", extension: "needs-permission", seenAt: 1_000 }]);
});

test("the browser's word is kept even while Passwords cannot be reached, and the refusal still lists the features", async () => {
    const [answer] = await run([{ type: "hello", id: "a", browser: "Brave", capturing: true }], down);
    expect(answer).toMatchObject({ type: "hello", id: "a", ok: false, code: "no-keyring", features: [KEYRING_NATIVE_BROWSER_STATUS] });
    expect(await readBrowserStatuses(join(dir, "browsers.json"))).toEqual([{ name: "Brave", extension: "capturing", seenAt: 1_000 }]);
});

test("a hello with a field nobody defined is refused as unreadable, under its id", async () => {
    const asked: KeyringRequest[] = [];
    const [answer] = await run([{ type: "hello", id: "a", browser: "Brave", profile: "Default" }], await keyring(asked));
    expect(answer).toMatchObject({ type: "hello", id: "a", ok: false, code: "bad-grant" });
    expect(asked).toEqual([]);
});

test("only a hello's answer carries features", async () => {
    const [answer] = await run([{ type: "candidates", id: "a", host: "github.com" }]);
    expect(answer).toMatchObject({ type: "candidates", id: "a", ok: true, items: [] });
    expect(answer).not.toHaveProperty("features");
});

test("a file another browser wrote over is read again, and a broken one starts over", async () => {
    const path = join(dir, "browsers.json");
    await Bun.write(path, "{not json");
    expect(await readBrowserStatuses(path)).toEqual([]);
    await recordBrowserStatus({ name: "Brave", extension: "capturing", seenAt: 5 }, path);
    await recordBrowserStatus({ name: "Chrome", extension: "off", seenAt: 6 }, path);
    expect((await readBrowserStatuses(path)).map((row) => row.name)).toEqual(["Brave", "Chrome"]);
});

test("the frames the host writes are the ones the browser reads", () => {
    const bytes = encodeNativeMessage({ type: "undo", id: "x", ok: true });
    expect(new NativeFrames().push(bytes)).toEqual([JSON.stringify({ type: "undo", id: "x", ok: true })]);
});
