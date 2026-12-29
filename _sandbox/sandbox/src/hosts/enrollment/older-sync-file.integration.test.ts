import { mkdtempSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { undefinedIfMissing } from "@intentic/base/errors";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { fileInstalls, grantFiles, revokeFilesByName, verifySyncToken } from "./file-access.js";
import { HOST_PEER } from "../host-peer.js";
import { foldSyncEnrollmentsStep } from "./older-sync-file.js";

// THE SYNC ENROLLMENTS OF RELEASES BEFORE 1.468.0, both ways: folded into the device records at boot, and written from them
// for a sandbox put back on such a release. Real files under a history root; `boot` runs the step as the boot step does.

const ROG = "m-rog-0123456789";
const OMEN = "m-omen-0123456789";
const HOUR = 60 * 60_000;

const world = () => {
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "older-sync-home-"));
    const history = mkdtempSync(join(tmpdir(), "older-sync-"));
    const at = (name: string) => join(history, name);
    const text = async (name: string): Promise<string | undefined> => await readFile(at(name), "utf8").catch(undefinedIfMissing);
    const services = {
        hosts: filePeerStore(history, HOST_PEER.store),
        logger: unstubbed<Services["logger"]>("logger", {}),
        config: { ...testConfig, historyRoot: history },
        // Nobody is named by a grant made here, so neither is asked (paired-by.integration.test.ts).
        ownerEmail: async () => undefined,
        members: unstubbed<Services["members"]>("members", {}),
    };
    return {
        services,
        hosts: services.hosts,
        // Answers what the step changed, having written it.
        boot: async (): Promise<readonly string[]> => {
            const plan = await foldSyncEnrollmentsStep.plan({
                // SAFETY: the step reads only the history root.
                roots: { history } as Parameters<typeof foldSyncEnrollmentsStep.plan>[0]["roots"],
                read: async (path) => await readFile(path, "utf8").catch(undefinedIfMissing),
                list: readdir,
                kind: async (path) => ((await stat(path).catch(undefinedIfMissing)) === undefined ? undefined : "file"),
            });
            for (const [path, content] of plan?.writes ?? []) {
                await writeFile(path, content ?? "");
            }
            return plan?.changes ?? [];
        },
        older: {
            read: async () => JSON.parse((await text("sync-enrollments.json")) ?? "[]") as Record<string, unknown>[],
            write: async (rows: readonly object[]) => await writeFile(at("sync-enrollments.json"), JSON.stringify(rows)),
        },
        device: async (records: readonly object[]) => await writeFile(at("host-enrollments.json"), JSON.stringify({ hosts: records })),
        verify: async (token: string) => await verifySyncToken(services, token, false),
        ids: async () => (await services.hosts.records()).value.map(({ id }) => id),
    };
};

const row = (name: string, more: object = {}) => ({
    key: `ssh-ed25519 AAAA${name} ${name}`,
    tokenDigest: sha256Hex(`ist_${name}`),
    mode: "mirror",
    machine: name,
    enrolledAt: 1,
    seenAt: 2,
    ...more,
});
const record = (id: string, machineId: string, more: object = {}) => ({ id, hash: sha256Hex(`iht_${id}`), enrolledAt: 1, card: id, environment: "native", machineId, ...more });

test("folds each sync enrollment into the device of the same computer and environment, and keeps the rest working alone", async () => {
    const { boot, device, older, verify, hosts, ids, services } = world();
    await device([record("rog", ROG), record("omen", OMEN)]);
    await older.write([
        row("ROG", { mode: "sync", machineId: ROG, environment: "native" }),
        row("ROG-Ubuntu", { machineId: ROG, environment: "wsl:Ubuntu" }),
        row("never-said"),
    ]);

    expect(await boot()).toHaveLength(1);
    expect(await ids()).toEqual(["rog", "omen", "files:ROG-Ubuntu", "files:never-said"]);
    // Nobody pairs again: every token opens what it opened before.
    expect(await Promise.all(["ist_ROG", "ist_ROG-Ubuntu", "ist_never-said"].map(verify))).toEqual([
        { kind: "enrolled", id: "rog", card: "rog", files: "sync" },
        { kind: "enrolled", id: "files:ROG-Ubuntu", card: "", files: "mirror" },
        { kind: "enrolled", id: "files:never-said", card: "", files: "mirror" },
    ]);
    expect(await hosts.verify("iht_rog")).toEqual({ kind: "enrolled", id: "rog", card: "rog" });
    expect((await fileInstalls(services)).map(({ sync }) => [sync.machine, sync.mode, sync.environment])).toEqual([
        ["rog", "sync", "native"],
        ["ROG-Ubuntu", "mirror", "wsl:Ubuntu"],
        ["never-said", "mirror", undefined],
    ]);
    // Settled: the next boot has nothing to do, before any write and after one.
    expect(await boot()).toEqual([]);
    await hosts.amend("omen", { seenAt: 5 });
    expect(await boot()).toEqual([]);
});

test("reads a device file from before records named their card, and leaves one it cannot read alone", async () => {
    const { boot, device, older, ids } = world();
    await device([{ id: "rog::wsl:Ubuntu", hash: sha256Hex("iht_rog"), enrolledAt: 1 }]);
    await older.write([row("laptop")]);
    await boot();
    expect(await ids()).toEqual(["rog::wsl:Ubuntu", "files:laptop"]);

    const broken = world();
    await broken.device([{ id: 1 }]);
    await broken.older.write([row("laptop")]);
    expect(await broken.boot()).toEqual([]);
    // Not "revoked", which the laptop would take for good.
    expect((await broken.verify("ist_laptop")).kind).toBe("unreadable");
});

test("a sync file it cannot read costs its computers a wait, never their pairing", async () => {
    const { boot, services, verify } = world();
    await writeFile(join(services.config.historyRoot, "sync-enrollments.json"), "{ not json");
    expect(await boot()).toEqual([]);
    expect((await verify("ist_laptop")).kind).toBe("unreadable");
    await expect(revokeFilesByName(services, "laptop")).rejects.toThrow("sync-enrollments.json could not be read by this build");
    // A device pairs all the same: it is not this file's to hold.
    expect((await services.hosts.enroll(services.hosts.mintPairing("rog").token))?.id).toBe("rog");
});

test("an older release put back finds every computer that syncs, by the token it holds, and none that was revoked", async () => {
    const { hosts, older, services } = world();
    // One pairing that was good for both: the files are opened by the device's own token.
    const { token } = (await hosts.enroll(hosts.mintPairing("rog").token, () => ({ machineId: ROG, files: { key: "ssh-ed25519 AAAArog ROG", mode: "sync" } }))) ?? {};
    const files = await grantFiles(services, { key: "ssh-ed25519 AAAAomen omen", mode: "mirror" }, {});
    await grantFiles(services, { key: "ssh-ed25519 AAAAgone gone", mode: "mirror" }, {});
    await revokeFilesByName(services, "gone");
    // What only syncs is no device on any release: its record holds no digest a device door could match.
    expect((await hosts.records()).value.map(({ id, hash }) => [id, hash])).toEqual([
        ["rog", sha256Hex(token ?? "")],
        ["files:omen", ""],
    ]);
    expect((await older.read()).map(({ machine, mode, tokenDigest, machineId }) => [machine, mode, tokenDigest, machineId])).toEqual([
        ["rog", "sync", sha256Hex(token ?? ""), ROG],
        ["omen", "mirror", sha256Hex(files.token), undefined],
    ]);
});

test("what an older release enrolled, revoked or rotated meanwhile is what the records say once this one is back", async () => {
    const { boot, hosts, older, services, verify, ids } = world();
    const device = await hosts.enroll(hosts.mintPairing("rog").token, () => ({ machineId: ROG, files: { key: "ssh-ed25519 AAAArog ROG", mode: "sync" } }));
    await grantFiles(services, { key: "ssh-ed25519 AAAAomen omen", mode: "mirror" }, {});
    const [rog] = await older.read();
    // On the older release: rog's agent enrolls its key again, omen is revoked, and a new laptop comes.
    await older.write([{ ...rog, tokenDigest: sha256Hex("ist_rotated"), enrolledAt: Date.now() }, row("laptop")]);

    await boot();
    expect(await ids()).toEqual(["rog", "files:laptop"]);
    expect(await verify("ist_rotated")).toEqual({ kind: "enrolled", id: "rog", card: "rog", files: "sync" });
    expect(await verify(device?.token ?? "")).toEqual({ kind: "unknown" });
    expect((await hosts.verify(device?.token ?? "")).kind).toBe("enrolled");
    expect((await verify("ist_laptop")).kind).toBe("enrolled");
    expect(await boot()).toEqual([]);
});

// The older file never says who paired a computer, and is read at every start: a grant that is still the one it holds keeps its
// person, and one an older release made in its place is nobody's to name.
test("who paired a computer outlives every start, until an older release enrolls it again", async () => {
    const { boot, hosts, older, services } = world();
    const named = async () => (await hosts.records()).value.map(({ files }) => files?.mintedBy);
    await hosts.enroll(hosts.mintPairing("rog").token, () => ({ machineId: ROG, files: { key: "ssh-ed25519 AAAArog ROG", mode: "sync", mintedBy: "ada@example.com" } }));
    await grantFiles(services, { key: "ssh-ed25519 AAAAomen omen", mode: "mirror", mintedBy: "cole@example.com" }, {});
    expect(await boot()).toEqual([]);
    expect(await named()).toEqual(["ada@example.com", "cole@example.com"]);
    const [rog, omen] = await older.read();
    await older.write([rog ?? {}, { ...omen, tokenDigest: sha256Hex("ist_rotated") }]);
    await boot();
    expect(await named()).toEqual(["ada@example.com", undefined]);
});

// The file is written first: a daemon that died between the two writes comes back to what the second was about to say.
test("a write cut short between the two files is finished at the next boot", async () => {
    const { boot, older, services, verify } = world();
    const { token } = await grantFiles(services, { key: "ssh-ed25519 AAAAlaptop laptop", mode: "mirror" }, {});
    await older.write([]);
    await boot();
    expect(await verify(token)).toEqual({ kind: "unknown" });
    await older.write([row("desk", { enrolledAt: Date.now() - HOUR })]);
    await boot();
    expect((await verify("ist_desk")).kind).toBe("enrolled");
});
