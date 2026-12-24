import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { REMOTED_BIN_ENV, type RemotedBinaryIo, remotedCanExist, resolveRemoted } from "./remoted-binary.js";
import {
    allowFrom,
    allowsAnything,
    EMPTY_REMOTED_CONFIG,
    parseStatusLine,
    type RemotedConfig,
    type RemotedUplink,
    withAllow,
    withoutUplinks,
    withUplink,
} from "./remoted-files.js";

/* What the agent writes for intentic-remoted and reads back from it, without a remoted: what a link's switches allow,
   one uplink per link in the config, a status line read forward-compatibly, and which remoted is started. */

const uplink = (id: string, over: Partial<RemotedUplink> = {}): RemotedUplink => ({
    id,
    url: `${id}`.replace("https://", "http://127.0.0.1:7/"),
    device: "rog",
    uplinkToken: "tok",
    mediaKey: "k".repeat(43),
    allow: { view: true, control: false, terminal: false },
    generation: 1,
    ...over,
});
const ALPHA = "https://alpha.example.dev";
const BETA = "https://beta.example.dev";
const config = (...uplinks: RemotedUplink[]): RemotedConfig => ({ ...EMPTY_REMOTED_CONFIG, uplinks });

test("each of the people's, hearing and camera switches is its own permission, and the agents' switches are none of them", () => {
    const agents = DeviceScopesSchema.parse({ shell: "on", write: "on", screen: "on", control: "on", sandboxes: "on", destructive: "on", programs: "on" });
    const none = { view: false, control: false, terminal: false, hearOutput: false, hearMic: false, seeCamera: false };
    expect(allowFrom(agents)).toEqual(none);
    // A grant cached by an agent from before these switches has none of them, and an allow it wrote says nothing of the newer.
    expect(allowFrom({})).toEqual(none);
    expect([none, { view: false, control: false, terminal: false }].map(allowsAnything)).toEqual([false, false]);
    for (const [name, permission] of [
        ["remoteView", "view"],
        ["remoteControl", "control"],
        ["remoteTerminal", "terminal"],
        ["hearOutput", "hearOutput"],
        ["hearMic", "hearMic"],
        ["seeCamera", "seeCamera"],
    ] as const) {
        const allow = allowFrom({ ...agents, [name]: "on" });
        expect(allow).toEqual({ ...none, [permission]: true });
        // Each alone is worth an uplink.
        expect(allowsAnything(allow)).toBe(true);
    }
});

describe("one uplink per link", () => {
    test("a link's uplink is replaced or dropped, and nothing else is touched", () => {
        const before = { ...config(uplink(ALPHA), uplink(BETA)), paused: true, notBefore: 1_763_650_000_000 };
        const fresh = uplink(ALPHA, { uplinkToken: "fresh", generation: 2 });
        expect(withUplink(before, fresh)).toEqual({ ...before, uplinks: [uplink(BETA), fresh] });
        expect(withoutUplinks(before, new Set([ALPHA]))).toEqual({ ...before, uplinks: [uplink(BETA)] });
    });

    test("a switch change rewrites what its uplink allows, and the uplink goes once it allows nothing", () => {
        const before = config(uplink(ALPHA), uplink(BETA));
        expect(withAllow(before, ALPHA, { view: true, control: true, terminal: false }).uplinks).toEqual([
            uplink(BETA),
            uplink(ALPHA, { allow: { view: true, control: true, terminal: false } }),
        ]);
        expect(withAllow(before, ALPHA, { view: false, control: false, terminal: false }).uplinks).toEqual([uplink(BETA)]);
        // Hearing switched on rewrites it too, and keeps an uplink that allows people nothing.
        const hearing = { view: false, control: false, terminal: false, hearOutput: true, hearMic: false };
        expect(withAllow(before, ALPHA, hearing).uplinks).toEqual([uplink(BETA), uplink(ALPHA, { allow: hearing })]);
    });

    // The same object back is how the writer knows to leave the file alone.
    test("a grant that changes nothing, or names a link with no uplink, is the same config", () => {
        const before = config(uplink(ALPHA));
        expect(withAllow(before, ALPHA, { view: true, control: false, terminal: false })).toBe(before);
        expect(withAllow(before, BETA, { view: true, control: true, terminal: true })).toBe(before);
        // An allow written before the hearing switches is the same as one with both off.
        expect(withAllow(before, ALPHA, { view: true, control: false, terminal: false, hearOutput: false, hearMic: false })).toBe(before);
    });
});

test("a status line is read with whatever a newer remoted adds, and a line that is not a status is nothing", () => {
    const line = {
        type: "status" as const,
        version: "1.2.3",
        pid: 4242,
        uplinks: [{ id: ALPHA, state: "parked", since: 1, extra: true }],
        people: [{ uplink: ALPHA, kind: "file-transfer", session: "f-1", since: 2 }],
        terminals: 2,
        environments: ["native", "wsl:Ubuntu"],
        monitors: [],
        cursor: { x: 1 },
    };
    // This one is from before hearing and cameras, which it says nothing of.
    expect(parseStatusLine(JSON.stringify(line))).toEqual(line);
    const { people: _gone, ...noPeople } = line;
    for (const other of ["2026-11-20T13:00:00Z INFO remoted: listening", "{not json", JSON.stringify({ ...line, type: "metrics" }), JSON.stringify(noPeople)]) {
        expect(parseStatusLine(other)).toBeUndefined();
    }
});

describe("which remoted is started", () => {
    const io = (over: Partial<RemotedBinaryIo> = {}): RemotedBinaryIo & { fetched: string[] } => {
        const fetched: string[] = [];
        return {
            env: {},
            platform: "linux",
            arch: "x64",
            exists: () => false,
            localBuild: () => undefined,
            versionOf: () => undefined,
            fetch: async (version, path) => void fetched.push(`${version} → ${path}`),
            log: () => undefined,
            ...over,
            fetched,
        };
    };
    const TARGET = "/home/me/.intentic/machine/bin/intentic-remoted";

    test("advertised where one can be had: an override, one already in bin/, or a published platform", () => {
        expect(remotedCanExist({}, false, "darwin", "arm64")).toBe(false);
        expect(remotedCanExist({ [REMOTED_BIN_ENV]: "/opt/remoted" }, false, "darwin", "arm64")).toBe(true);
        expect(remotedCanExist({ [REMOTED_BIN_ENV]: "" }, false, "darwin", "arm64")).toBe(false);
        expect(remotedCanExist({}, true, "darwin", "arm64")).toBe(true);
        expect(remotedCanExist({}, false, "linux", "arm64")).toBe(true);
    });

    test("the override wins in every build, and one that names nothing is refused", async () => {
        const fake = io({ env: { [REMOTED_BIN_ENV]: "/opt/fake-remoted" }, exists: (path) => path === "/opt/fake-remoted" });
        expect(await resolveRemoted("1.400.0", fake, TARGET)).toBe("/opt/fake-remoted");
        await expect(resolveRemoted("1.400.0", io({ env: { [REMOTED_BIN_ENV]: "/opt/gone" } }), TARGET)).rejects.toThrow("/opt/gone, which does not exist");
        expect(fake.fetched).toEqual([]);
    });

    test("a from-source agent takes its checkout's build and never downloads", async () => {
        const built = io({ localBuild: () => "/checkout/_devices/remoted/dist-bin/intentic-remoted-linux-amd64" });
        expect(await resolveRemoted(DEV_VERSION, built, TARGET)).toBe("/checkout/_devices/remoted/dist-bin/intentic-remoted-linux-amd64");
        const none = io({ exists: () => true, versionOf: () => DEV_VERSION });
        await expect(resolveRemoted(DEV_VERSION, none, TARGET)).rejects.toThrow(/built from source/);
        expect([...built.fetched, ...none.fetched]).toEqual([]);
    });

    test("the one in bin/ is started when it answers this agent's version, and fetched when it answers another or none", async () => {
        const current = io({ exists: () => true, versionOf: () => "1.400.0" });
        expect(await resolveRemoted("1.400.0", current, TARGET)).toBe(TARGET);
        expect(current.fetched).toEqual([]);

        const older = io({ exists: () => true, versionOf: () => "1.399.0" });
        expect(await resolveRemoted("1.400.0", older, TARGET)).toBe(TARGET);
        expect(older.fetched).toEqual([`1.400.0 → ${TARGET}`]);

        const missing = io();
        expect(await resolveRemoted("1.400.0", missing, TARGET)).toBe(TARGET);
        expect(missing.fetched).toEqual([`1.400.0 → ${TARGET}`]);
    });

    test("asked for by several at once it is fetched once, and again after a fetch that failed", async () => {
        const asked: PromiseWithResolvers<void>[] = [];
        const waiting = io({
            fetch: async () => {
                const one = Promise.withResolvers<void>();
                asked.push(one);
                await one.promise;
            },
        });
        const first = [resolveRemoted("1.400.0", waiting, TARGET), resolveRemoted("1.400.0", waiting, TARGET), resolveRemoted("1.400.0", waiting, TARGET)];
        expect(asked).toHaveLength(1);
        asked[0]?.reject(new Error("the network went away"));
        expect((await Promise.allSettled(first)).map((one) => one.status)).toEqual(["rejected", "rejected", "rejected"]);

        const again = resolveRemoted("1.400.0", waiting, TARGET);
        expect(asked).toHaveLength(2);
        asked[1]?.resolve();
        expect(await again).toBe(TARGET);
    });

    test("a fetch that fails, or a platform with no release of it, is refused saying why", async () => {
        const failing = io({
            fetch: async () => await Promise.reject(new Error("the SHA256SUMS of v1.400.0 lists no intentic-remoted-linux-amd64")),
        });
        await expect(resolveRemoted("1.400.0", failing, TARGET)).rejects.toThrow("the SHA256SUMS of v1.400.0 lists no intentic-remoted-linux-amd64");
        await expect(resolveRemoted("1.400.0", io({ platform: "darwin", arch: "arm64" }), TARGET)).rejects.toThrow("no intentic-remoted is published for darwin on arm64");
    });
});
