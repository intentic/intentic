import { existsSync, mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueOnFile } from "@intentic/base/fs";
import { unstubbed } from "@intentic/testing";
import type { DeviceReport } from "@intentic/sandbox-contract/schemas/devices";
import type { MachineIdentity } from "@intentic/sandbox-contract/schemas/hosts";
import { loopbackProof, proofKeyOf } from "@intentic/sandbox-contract/protocol/doors/loopback-proof";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { burnsAt, type SyncMode, syncPairConsumedDocument } from "../../peers/enrollment.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { ManifestUnreadableError } from "../../store/json-file.js";
import {
    deviceReports,
    dropUnusedInstalls,
    fileInstalls,
    grantFiles,
    noteInstall,
    proveInstall,
    recordDeviceReport,
    restoreAuthorizedKeys,
    revokeFilesByName,
    revokeFilesByToken,
    syncPairings,
    verifySyncToken,
} from "./file-access.js";
import { revokeSuperseded } from "../host-dedupe.js";
import { HOST_PEER } from "../host-peer.js";

// One install's record on the real store, over a history root and a HOME of the test's own: authorized_keys lands there,
// not in the real home. `online` is which connections hold a socket.
const world = (history = mkdtempSync(join(tmpdir(), "file-access-"))) => {
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "file-access-home-"));
    const online = new Set<string>();
    const hosts = filePeerStore(history, HOST_PEER.store);
    const services = {
        hosts,
        hostHub: unstubbed<Services["hostHub"]>("hostHub", { online: (id) => online.has(id) }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined }),
        config: { ...testConfig, historyRoot: history },
        // Nobody is named by a grant made here, so neither is asked (paired-by.integration.test.ts).
        ownerEmail: async () => undefined,
        members: unstubbed<Services["members"]>("members", {}),
    };
    return {
        ...services,
        services,
        history,
        online,
        grant: async (key: string, mode: SyncMode, said: MachineIdentity = {}) => (await grantFiles(services, { key, mode }, said)).token,
        verify: (token: string, checkedIn = true) => verifySyncToken(services, token, checkedIn),
        // Pairs a device card's connection, as an agent that said which computer it is.
        pair: async (id: string, machineId?: string): Promise<string> => {
            const enrolled = await hosts.enroll(hosts.mintPairing(id).token, () => (machineId === undefined ? {} : { machineId }));
            return enrolled?.token ?? "";
        },
        holding: async (mode?: SyncMode) => (await fileInstalls(services)).flatMap(({ sync }) => (mode === undefined || sync.mode === mode ? [sync.machine] : [])),
        authorized: async () => (await readFile(join(process.env["HOME"] ?? "", ".ssh", "authorized_keys"), "utf8")).split("\n").filter((line) => line !== ""),
    };
};

// A mirror's line: its key after options that leave it one program to run, and nothing else sshd offers.
const portsAlone = (line: string) => expect.stringMatching(new RegExp(`^restrict,command="[^"]*mirror-shell[^"]*" ${line.replaceAll("+", "\\+")}$`));

const key = (machine: string): string => `ssh-ed25519 AAAA${machine.replaceAll("-", "")} ${machine}`;
const ROG = { machineId: "m-rog-0123456789", environment: "native" };
const DAY = 24 * 60 * 60_000;

// Pins this door's use of pairings: single-use, time-limited, and mode-carrying — the enroll trusts the pairing's mode,
// not the agent.
describe("pairings for the files", () => {
    afterEach(() => jest.useRealTimers());

    const table = () => {
        const history = mkdtempSync(join(tmpdir(), "sync-pairings-"));
        return { pending: syncPairings(burnsAt(syncPairConsumedDocument, history)), history };
    };
    const LAPTOP = { key: key("laptop"), mode: "mirror" as const };

    it("grants its mode to any key while unspent, then to the key that redeemed it alone", async () => {
        const { pending } = table();
        const { token } = pending.mint("mirror");
        expect(pending.pairedFor(token, key("stranger"))).toEqual({ mode: "mirror" });
        await pending.spend(token, LAPTOP);
        expect(pending.pairedFor(token, LAPTOP.key)).toEqual({ mode: "mirror" });
        expect(pending.pairedFor(token, key("stranger"))).toBeUndefined();
        expect(pending.pairedFor("never-minted", LAPTOP.key)).toBeUndefined();
    });

    it("ends the redeeming key's window with the pairing's lifetime, and at any revoke", async () => {
        jest.useFakeTimers();
        const { pending } = table();
        const [first, second] = [pending.mint("mirror"), pending.mint("mirror")];
        await pending.spend(first.token, LAPTOP);
        jest.advanceTimersByTime((first.expiresIn + 1) * 1000);
        expect(pending.pairedFor(first.token, LAPTOP.key)).toBeUndefined();
        expect(pending.pairedFor(second.token, LAPTOP.key)).toBeUndefined();

        const third = pending.mint("mirror");
        await pending.spend(third.token, LAPTOP);
        pending.forget();
        expect(pending.pairedFor(third.token, LAPTOP.key)).toBeUndefined();
    });

    // The setup-time token lives in the container's env, which survives every restart; once redeemed it must stay dead
    // or a leaked env becomes permanent access.
    it("arms the setup-time token once and never re-arms it after redemption, and still arms a later claim's", async () => {
        const { pending, history } = table();
        expect(await pending.arm("setup-time-token", "sync")).toBe(true);
        await pending.spend("setup-time-token", { ...LAPTOP, mode: "sync" });

        // New table, same env and token: the burn lives on /history, which survives the restart.
        const rebooted = syncPairings(burnsAt(syncPairConsumedDocument, history));
        expect(await rebooted.arm("setup-time-token", "sync")).toBe(false);
        expect(rebooted.pairedFor("setup-time-token", LAPTOP.key)).toBeUndefined();
        expect(await rebooted.arm("second-claim", "sync")).toBe(true);
    });
});

describe("an install let at the files alone", () => {
    it("mirrors ports beside any number of others, each under a token of its own", async () => {
        const { grant, verify, holding, authorized, hosts } = world();
        const tokens = [await grant(key("laptop-a"), "mirror"), await grant(key("laptop-b"), "mirror")];
        expect(await Promise.all(tokens.map((token) => verify(token)))).toEqual([
            { kind: "enrolled", id: "files:laptop-a", card: "", files: "mirror" },
            { kind: "enrolled", id: "files:laptop-b", card: "", files: "mirror" },
        ]);
        expect(await holding()).toEqual(["laptop-a", "laptop-b"]);
        expect(await authorized()).toEqual([portsAlone(key("laptop-a")), portsAlone(key("laptop-b"))]);
        // No card grants it anything: it is no device, and its token opens no device door.
        expect(await hosts.list()).toEqual([]);
        expect(await hosts.verify(tokens[0] ?? "")).toEqual({ kind: "unknown" });
    });

    it("takes the file sync from whoever held it, and leaves the mirrors", async () => {
        const { grant, verify, holding } = world();
        const mirror = await grant(key("laptop-b"), "mirror");
        const first = await grant(key("laptop-a"), "sync");
        await grant(key("laptop-c"), "sync");
        expect(await verify(first)).toEqual({ kind: "unknown" });
        expect((await verify(mirror)).kind).toBe("enrolled");
        expect(await holding("sync")).toEqual(["laptop-c"]);
        expect(await holding("mirror")).toEqual(["laptop-b"]);
    });

    it("rotates its token when it enrolls again, by the same key under any comment or as the same install under a new key", async () => {
        const { grant, verify, holding, authorized } = world();
        const first = await grant("ssh-ed25519 AAAAone laptop", "mirror", ROG);
        const second = await grant("ssh-ed25519 AAAAone laptop-native", "mirror");
        expect(await verify(first)).toEqual({ kind: "unknown" });
        expect((await verify(second)).kind).toBe("enrolled");
        await grant("ssh-ed25519 AAAAone laptop", "mirror", ROG);
        await grant("ssh-ed25519 AAAAtwo laptop", "mirror", ROG);
        expect(await holding()).toEqual(["laptop"]);
        expect(await authorized()).toEqual([portsAlone("ssh-ed25519 AAAAtwo laptop")]);
    });

    it("opens a shell to the file sync's key alone, and to a key no longer than it syncs files", async () => {
        const { services, grant, authorized } = world();
        await grant(key("laptop"), "sync", ROG);
        expect(await authorized()).toEqual([key("laptop")]);
        // The same computer pairs again, for ports alone: the key stays and the shell goes.
        await grant(key("laptop"), "mirror", ROG);
        expect(await authorized()).toEqual([portsAlone(key("laptop"))]);
        await grant(key("laptop"), "sync", ROG);
        expect(await authorized()).toEqual([key("laptop")]);
        // A computer paired before a mirror's key was narrowed: its line is written again from its record at the next start.
        await grant(key("omen"), "mirror");
        await writeFile(join(process.env["HOME"] ?? "", ".ssh", "authorized_keys"), `${key("laptop")}\n${key("omen")}\n`);
        await restoreAuthorizedKeys(services);
        expect(await authorized()).toEqual([key("laptop"), portsAlone(key("omen"))]);
    });

    // WSL hands every distro the PC's hostname, and an agent from before 2026-10-05 names its key by it.
    it("tells two keys that share a comment apart by name, and keeps a report for each", async () => {
        const { services, grant, verify, holding } = world();
        const windows = await grant("ssh-ed25519 AAAAwindows ROG", "sync");
        const wsl = await grant("ssh-ed25519 AAAAwsl ROG", "mirror");
        await recordDeviceReport(services, windows, report("C:\\code"));
        await recordDeviceReport(services, wsl, report("/home/ada/code", { distro: "Ubuntu" }));
        expect((await fileInstalls(services)).map((held) => [held.sync.machine, held.report?.pairings[0]?.localDir])).toEqual([
            ["ROG", "C:\\code"],
            ["ROG-2", "/home/ada/code"],
        ]);
        expect(await revokeFilesByName(services, "ROG-2")).toBe(true);
        expect((await verify(windows)).kind).toBe("enrolled");
        expect(await verify(wsl)).toEqual({ kind: "unknown" });
        expect(await holding()).toEqual(["ROG"]);
        // A key that comes back is not shown what it reported before it was revoked.
        await grant("ssh-ed25519 AAAAwsl ROG", "mirror");
        expect((await deviceReports(services)).map((held) => held.pairings[0]?.localDir)).toEqual(["C:\\code"]);
    });
});

const report = (folder: string, { machineId, distro }: { machineId?: string; distro?: string } = {}): DeviceReport => ({
    ...(machineId === undefined ? {} : { machineId }),
    hostname: "ROG",
    os: "linux",
    ...(distro === undefined ? {} : { wsl: { distro } }),
    pairings: [{ sandboxId: "sandbox-abc", mode: "sync", localDir: folder }],
    ports: [],
    agent: { running: true },
    capturedAt: 1,
});

// The point of the one record: whichever grant came first, the second lands beside it, and each still ends on its own.
describe("a computer that holds a card and the files", () => {
    it("holds one record, whichever door it came through first", async () => {
        for (const cardFirst of [true, false]) {
            const { services, hosts, pair, grant, verify } = world();
            const device = cardFirst ? await pair("rog", ROG.machineId) : "";
            const files = await grant(key("ROG"), "sync", ROG);
            const token = cardFirst ? device : await pair("rog", ROG.machineId);
            await noteInstall(services, "rog", ROG);
            // A connect folds what the same install held before (host-peer.ts `onConnected`).
            await revokeSuperseded(services, "rog");

            expect((await hosts.records()).value.map(({ id }) => id)).toEqual(["rog"]);
            expect(await hosts.verify(token)).toEqual({ kind: "enrolled", id: "rog", card: "rog" });
            expect(await verify(files)).toEqual({ kind: "enrolled", id: "rog", card: "rog", files: "sync" });
            // Neither token opens the other's door: the files' came from a pairing that was good for nothing more.
            expect(await hosts.verify(files)).toEqual({ kind: "unknown" });
            expect(await verify(token)).toEqual({ kind: "unknown" });
        }
    });

    it("keeps its file access through a re-pairing of the card, and through a rename", async () => {
        const { hosts, pair, grant, verify, authorized } = world();
        await pair("rog", ROG.machineId);
        const files = await grant(key("ROG"), "sync", ROG);
        const again = await pair("rog", ROG.machineId);
        expect((await verify(files)).kind).toBe("enrolled");
        await hosts.relabelCard("rog", "desk");
        expect(await verify(files)).toEqual({ kind: "enrolled", id: "desk", card: "desk", files: "sync" });
        expect(await hosts.verify(again)).toEqual({ kind: "enrolled", id: "desk", card: "desk" });
        expect(await authorized()).toEqual([key("ROG")]);
    });

    it("loses the old computer's file access when its card is paired to another", async () => {
        const { pair, grant, verify, authorized } = world();
        await pair("laptop", "m-old-0123456789");
        const files = await grant(key("old"), "sync", { machineId: "m-old-0123456789", environment: "native" });
        await pair("laptop", "m-new-0123456789");
        expect(await verify(files)).toEqual({ kind: "unknown" });
        expect(await authorized()).toEqual([]);
    });

    it("gives up the files alone, by its own token or by name, and everything with its card", async () => {
        const { services, hosts, pair, grant, verify, authorized } = world();
        const device = await pair("rog", ROG.machineId);
        expect(await revokeFilesByToken(services, await grant(key("ROG"), "sync", ROG))).toBe(true);
        expect((await hosts.verify(device)).kind).toBe("enrolled");
        await grant(key("ROG"), "sync", ROG);
        expect(await revokeFilesByName(services, "rog")).toBe(true);
        expect((await hosts.verify(device)).kind).toBe("enrolled");
        expect(await authorized()).toEqual([]);

        const files = await grant(key("ROG"), "sync", ROG);
        await grant(key("omen"), "mirror");
        await hosts.revokeCard("rog");
        expect(await verify(files)).toEqual({ kind: "unknown" });
        expect(await hosts.verify(device)).toEqual({ kind: "unknown" });
        expect(await authorized()).toEqual([portsAlone(key("omen"))]);
        expect(await revokeFilesByName(services, "rog")).toBe(false);
        expect(await revokeFilesByToken(services, "ist_never-enrolled")).toBe(false);
    });

    it("answers a loopback challenge for either of its tokens", async () => {
        const { services, pair, grant } = world();
        const tokens = [await pair("rog", ROG.machineId), await grant(key("ROG"), "sync", ROG)];
        for (const digest of tokens.map(sha256Hex)) {
            expect(await proveInstall(services, proofKeyOf(digest), "sandbox-abc", "challenge")).toBe(loopbackProof(digest, "sandbox-abc", "challenge"));
        }
        expect(await proveInstall(services, proofKeyOf(sha256Hex("ist_nobody")), "sandbox-abc", "challenge")).toBeUndefined();
    });
});

// WHICH COMPUTER HOLDS AN ENROLLMENT: said by the agent when it enrolls, or stamped once from the first report of an agent
// that enrolled before it could say, never from a report filed under another machine's token.
test("a first report that says which computer it is from folds the record into that computer's card", async () => {
    const { services, hosts, pair, grant, verify } = world();
    await pair("rog", ROG.machineId);
    const files = await grant(key("ROG"), "mirror");
    expect((await hosts.records()).value.map(({ id }) => id)).toEqual(["rog", "files:ROG"]);

    expect(await recordDeviceReport(services, files, report("C:\\code", { machineId: ROG.machineId }))).toBe(true);
    expect((await hosts.records()).value.map(({ id }) => id)).toEqual(["rog"]);
    expect(await verify(files)).toEqual({ kind: "enrolled", id: "rog", card: "rog", files: "mirror" });
    expect((await fileInstalls(services))[0]?.report?.pairings[0]?.localDir).toBe("C:\\code");

    expect(await recordDeviceReport(services, "ist_nobody", report("/tmp", { machineId: "m-intruder-00001" }))).toBe(false);
    expect((await hosts.records()).value.map(({ machineId }) => machineId)).toEqual([ROG.machineId]);
});

// Verification is the only signal a live sync gives; if it doesn't stamp, nothing marks the machine as here.
test("a watcher's poll stamps the record at most once a minute; the transport and a stranger never do", async () => {
    const { services, hosts, grant, verify } = world();
    const token = await grant(key("laptop-a"), "sync");
    // Read once the write behind the last poll has had its turn.
    const seenAt = async () => {
        await hosts.update(() => undefined);
        return (await fileInstalls(services))[0]?.sync.seenAt;
    };
    await verify(token, false);
    await verify("ist_not-enrolled");
    // No seenAt yet: the UI reads that as setup not finished, not as healthy.
    expect(await seenAt()).toBeUndefined();
    await verify(token);
    const first = await seenAt();
    expect(first).toEqual(expect.any(Number));
    await verify(token);
    expect(await seenAt()).toBe(first);
});

// (2026-12-30) A poll waited for its own stamp to be flushed to the disk, up to 29 seconds while agents were writing, and
// its computer, which waits ten, took the sandbox for unreachable.
describe("a poll whose stamp is slow, or cannot be written", () => {
    afterEach(() => jest.useRealTimers());

    // A disk that takes no write of the records until `release`, and how many writes were asked for.
    const slow = async () => {
        const at = world();
        await at.pair("rog", ROG.machineId);
        const token = await at.grant(key("ROG"), "mirror", ROG);
        const gate = Promise.withResolvers<void>();
        void queueOnFile(join(at.history, "host-enrollments.json"), () => gate.promise);
        const update = jest.spyOn(at.hosts, "update");
        return { ...at, token, update, release: gate.resolve, landed: () => at.hosts.update(() => undefined) };
    };

    it("is answered at once, starts no second write, and the stamp lands", async () => {
        const { services, verify, token, update, release, landed } = await slow();
        const seenAt = async () => (await fileInstalls(services))[0]?.sync.seenAt;
        for (let poll = 0; poll < 3; poll += 1) {
            expect((await verify(token)).kind).toBe("enrolled");
        }
        expect([update.mock.calls.length, await seenAt()]).toEqual([1, undefined]);
        release();
        await landed();
        expect(await seenAt()).toEqual(expect.any(Number));
    });

    it("does not bring back a grant revoked, or a name changed, while its stamp was being written", async () => {
        for (const stampFirst of [true, false]) {
            const { services, hosts, verify, authorized, token, release, landed } = await slow();
            const stamp = async () => expect((await verify(token)).kind).toBe("enrolled");
            await (stampFirst ? stamp() : undefined);
            const renamed = hosts.relabelCard("rog", "desk");
            const revoked = revokeFilesByToken(services, token);
            await (stampFirst ? undefined : stamp());
            release();
            await renamed;
            expect(await revoked).toBe(true);
            expect(await verify(token)).toEqual({ kind: "unknown" });
            await landed();
            expect((await hosts.records()).value.map(({ id, files }) => [id, files])).toEqual([["desk", undefined]]);
            expect(await authorized()).toEqual([]);
        }
    });

    it("is answered all the same when the write fails, which is tried and logged once a minute", async () => {
        const { services, hosts, grant } = world();
        const token = await grant(key("laptop"), "mirror");
        const full = new Error("ENOSPC: no space left on device");
        const update = jest.fn(async () => await Promise.reject(full));
        const warn = jest.fn();
        const failing = { ...services, hosts: { ...hosts, update }, logger: unstubbed<Services["logger"]>("logger", { warn }) };
        jest.useFakeTimers();
        for (const minute of [1, 2]) {
            for (let poll = 0; poll < 3; poll += 1) {
                expect((await verifySyncToken(failing, token, true)).kind).toBe("enrolled");
            }
            expect([update.mock.calls.length, warn.mock.calls.length]).toEqual([minute, minute]);
            jest.advanceTimersByTime(60_000);
        }
        expect(warn.mock.calls[0]?.[0]).toEqual({ err: full, id: "files:laptop" });
    });
});

describe("ninety days without a use", () => {
    it("ends the whole enrollment: the device token, the sync token and the key", async () => {
        const { services, hosts, pair, grant, verify, authorized } = world();
        const device = await pair("rog", ROG.machineId);
        const files = await grant(key("ROG"), "sync", ROG);
        await verify(files);
        const now = Date.now();
        await dropUnusedInstalls(services, DAY, now + 89 * DAY);
        expect((await verify(files, false)).kind).toBe("enrolled");
        await dropUnusedInstalls(services, DAY, now + 91 * DAY);
        expect(await verify(files)).toEqual({ kind: "unknown" });
        expect(await hosts.verify(device)).toEqual({ kind: "unknown" });
        expect(await authorized()).toEqual([]);
    });

    it("counts a socket as a use, and a record nothing has stamped yet from the first look", async () => {
        const { services, hosts, online, pair, grant } = world();
        await pair("server");
        await pair("closet");
        await grant(key("mirror"), "mirror");
        online.add("server");
        const now = Date.now();
        const ids = async () => (await hosts.records()).value.map(({ id }) => id);
        // Enrolled long before any of this was kept, by the look's own clock: none of them goes at the first one.
        await dropUnusedInstalls(services, DAY, now + 200 * DAY);
        expect(await ids()).toEqual(["server", "closet", "files:mirror"]);
        await dropUnusedInstalls(services, DAY, now + 290 * DAY);
        expect(await ids()).toEqual(["server"]);
    });

    it("does not count the days the sandbox was itself off, when no computer could have reached it", async () => {
        const { services, hosts, pair } = world();
        await pair("laptop");
        const now = Date.now();
        const ids = async () => (await hosts.records()).value.map(({ id }) => id);
        await dropUnusedInstalls(services, DAY, now);
        // Off for four months, then back: the laptop has its ninety days from here, less the one before it went off.
        await dropUnusedInstalls(services, 120 * DAY, now + 120 * DAY);
        expect(await ids()).toEqual(["laptop"]);
        await dropUnusedInstalls(services, DAY, now + 200 * DAY);
        expect(await ids()).toEqual(["laptop"]);
        await dropUnusedInstalls(services, DAY, now + 211 * DAY);
        expect(await ids()).toEqual([]);
    });
});

// Simulates a recreate: the store's volume persists, the container fs does not, so HOME points at a fresh dir.
test("survives a container recreate: authorized_keys is derived again from the records, empty for none", async () => {
    const { history, grant } = world();
    const token = await grant(key("laptop-a"), "sync");
    const recreated = world(history);
    expect(existsSync(join(process.env["HOME"] ?? "", ".ssh", "authorized_keys"))).toBe(false);
    await restoreAuthorizedKeys(recreated.services);
    expect(await recreated.authorized()).toEqual([key("laptop-a")]);
    expect((await recreated.verify(token)).kind).toBe("enrolled");

    const empty = world();
    await restoreAuthorizedKeys(empty.services);
    expect(await empty.authorized()).toEqual([]);
});

test("leaves authorized_keys matching the records however many writes race", async () => {
    const { services, grant, holding, authorized } = world();
    const machines = ["a", "b", "c", "d", "e", "f"].map((name) => `laptop-${name}`);
    await Promise.all(machines.map((machine) => grant(key(machine), "mirror")));
    await Promise.all([
        ...machines.slice(0, 3).map((machine) => revokeFilesByName(services, machine)),
        ...["g", "h"].map((name) => grant(key(`laptop-${name}`), "mirror")),
        grant(key("laptop-d"), "mirror"),
    ]);
    const kept = ["laptop-d", "laptop-e", "laptop-f", "laptop-g", "laptop-h"];
    expect((await holding()).toSorted()).toEqual(kept);
    expect((await authorized()).toSorted()).toEqual(kept.map((machine) => portsAlone(key(machine))));
});

// Records this daemon cannot read are its own problem: answered as a stranger's token, the laptop would drop its pairing;
// set aside and rewritten, every other computer would read as revoked; and a revoke answered "nobody" would leave the key.
test("over records it cannot read, a token is unreadable, an enrollment and a revoke are refused, and sshd admits nobody", async () => {
    const { services, history, grant, verify, authorized } = world();
    const token = await grant(key("laptop-a"), "mirror");
    const path = join(history, "host-enrollments.json");
    await writeFile(path, "{ not json");
    expect(await verify(token)).toEqual({ kind: "unreadable", detail: "the file is not valid JSON" });
    await expect(grant(key("laptop-b"), "mirror")).rejects.toBeInstanceOf(ManifestUnreadableError);
    expect(await authorized()).toEqual([portsAlone(key("laptop-a"))]);
    await expect(revokeFilesByName(services, "laptop-a")).rejects.toBeInstanceOf(ManifestUnreadableError);
    expect(await authorized()).toEqual([]);
    expect(await readFile(path, "utf8")).toBe("{ not json");
    expect(existsSync(`${path}.corrupt`)).toBe(false);
});
