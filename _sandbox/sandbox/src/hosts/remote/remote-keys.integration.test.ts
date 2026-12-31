import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createRemoteAccess } from "./remote-access.js";
import { fakeLink, fakeNetd, fakeRemoted } from "./remote-access.testing.js";
import { digestOf, fileRemoteKeys, type RemoteKeyStore, uplinkIdOf } from "./remote-keys.js";

// A temp directory stands in for the history volume, and one beside it for the run directory earlier builds kept the pairs in.
let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "remote-keys-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

const loaded = async (keys: RemoteKeyStore): Promise<RemoteKeyStore> => {
    await keys.load();
    return keys;
};

test("a device's pair is made once, owner-only, and read back by a daemon that restarted", async () => {
    const keys = await loaded(fileRemoteKeys(join(dir, "remote")));
    expect(keys.has("rog")).toBe(false);
    const made = keys.of("rog");
    await keys.saved("rog");
    expect(Buffer.from(made.uplinkToken, "base64url")).toHaveLength(32);
    expect(Buffer.from(made.mediaKey, "base64url")).toHaveLength(32);
    expect(made.uplinkToken).not.toBe(made.mediaKey);
    expect(statSync(join(dir, "remote", "rog.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "remote")).mode & 0o777).toBe(0o700);
    const restarted = await loaded(fileRemoteKeys(join(dir, "remote")));
    expect([restarted.has("rog"), restarted.of("rog"), restarted.held()]).toEqual([true, made, ["rog"]]);
    restarted.forget("rog");
    expect([restarted.has("rog"), restarted.held()]).toEqual([false, []]);
    expect(restarted.of("rog")).not.toEqual(made);
});

test("a pair an earlier build left in the run directory is moved over on first use, and one already moved is not replaced", async () => {
    const run = join(dir, "run");
    mkdirSync(run);
    const left = { uplinkToken: "old-uplink", mediaKey: "old-media" };
    writeFileSync(join(run, "z440.json"), JSON.stringify(left));
    writeFileSync(join(run, "broken.json"), "{");
    const keys = await loaded(fileRemoteKeys(join(dir, "remote"), { movedFrom: run }));
    expect([keys.held(), keys.of("z440")]).toEqual([["z440"], left]);
    expect(statSync(join(dir, "remote", "z440.json")).mode & 0o777).toBe(0o600);
    expect([existsSync(join(run, "z440.json")), existsSync(join(run, "broken.json"))]).toEqual([false, true]);
    // The container restarted: the run directory is empty, and the pair is still read.
    rmSync(run, { recursive: true });
    expect((await loaded(fileRemoteKeys(join(dir, "remote"), { movedFrom: run }))).of("z440")).toEqual(left);
    // A stale copy beside a moved pair loses to it.
    mkdirSync(run);
    writeFileSync(join(run, "z440.json"), JSON.stringify({ uplinkToken: "older", mediaKey: "older" }));
    expect((await loaded(fileRemoteKeys(join(dir, "remote"), { movedFrom: run }))).of("z440")).toEqual(left);
    expect(existsSync(join(run, "z440.json"))).toBe(false);
});

test("a connection key that is already a name is the uplink id; any other is made one, told apart by its digest", () => {
    expect(uplinkIdOf("rog")).toBe("rog");
    expect(uplinkIdOf("radarsu-server_2")).toBe("radarsu-server_2");
    expect(uplinkIdOf("rog::wsl:archlinux")).toBe(`rog-wsl-archlinux-${digestOf("rog::wsl:archlinux").slice(0, 8)}`);
    expect(uplinkIdOf("rog::wsl:arch.linux")).not.toBe(uplinkIdOf("rog::wsl:arch-linux"));
    const long = uplinkIdOf(`${"a".repeat(60)}::wsl:${"b".repeat(60)}`);
    expect(long).toMatch(/^[A-Za-z0-9_-]{64}$/u);
    // `printf token | sha256sum`, the digest netd computes of what remoted presents (netd's uplinks.blood).
    expect(digestOf("token")).toBe("3c469e9d6c5875d37a43f353d4f88e61fcf812c66eee3457465a40b0da4153e0");
});

test("after a container restart, a fresh daemon reading the store registers each device's same token with the new netd", async () => {
    const owner = { actor: { kind: "member", email: "owner@example.com", role: "owner" }, full: true } as const;
    const boot = async () => {
        const netd = fakeNetd();
        const link = fakeLink({ connect: (uplinkId) => netd.up(uplinkId) });
        // A new store each boot, reading only what the directory kept.
        const keys = await loaded(fileRemoteKeys(join(dir, "remote"), { movedFrom: join(dir, "run") }));
        const remote = createRemoteAccess({
            link: async () => link,
            keys,
            control: () => fakeRemoted().control,
            iceServers: async () => [],
            audit: () => undefined,
            logger: { info: () => undefined, warn: () => undefined },
        });
        remote.useNetd(netd.uplinks);
        return { netd, link, remote };
    };
    const before = await boot();
    before.netd.report();
    await before.remote.openScreen("rog", undefined, owner);
    const [started] = before.link.starts;
    before.remote.stop();

    // netd restarted with the container and knows nothing; its first report is empty.
    const after = await boot();
    after.netd.report();
    await setImmediate();
    expect(after.netd.told).toEqual([{ kind: "deviceUplink", device: "rog", tokenSha256: digestOf(started?.uplinkToken ?? "") }]);
    // remoted dials again with the token it was started with and is let in: an open finds it up and starts nothing.
    after.netd.up("rog");
    await after.remote.openScreen("rog", undefined, owner);
    expect(after.link.starts).toEqual([]);
    after.remote.stop();
});
