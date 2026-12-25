import { WORKSPACE_ROOT } from "@intentic/constants";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// config.ts derives its paths from homedir() at import time, so point HOME at a throwaway dir before importing
// (dynamic import, after the env is set), landing the state file in temp rather than the real ~/.intentic/machine.
process.env["HOME"] = mkdtempSync(join(tmpdir(), "sync-config-"));
process.env["USERPROFILE"] = process.env["HOME"];
const { moveSandboxToSsh, pairingTransport, readState, retireLegacyPairings, setMirrorOff, setPortIgnored, setPortIncluded, setSandboxGone, upsertPairing } = await import("../config.js");
const { readFile, rm, writeFile } = await import("node:fs/promises");
const { agentHome } = await import("@intentic/local-agent");
const syncStatePath = join(agentHome("machine").dir, "sync.json");

const pairing = (sandboxId: string, localDir: string) => ({
    sandboxUrl: `https://${sandboxId}/`,
    sandboxId,
    mode: "sync" as const,
    localDir,
    syncToken: `ist_${sandboxId}`,
});

const local = pairing("sandbox-0738cd6b5027-intentic-dev", "/home/dev/intentic/radarsu-local-0738cd6b5027");
const web = pairing("sandbox-bce57bb9fe3b-intentic-dev", "/home/dev/intentic/radarsu-web-platform-bce57bb9fe3b");

// A fresh machine per test: remove the state file outright rather than writing an empty one through
// updateState, which reads first and would itself fail on the malformed file one test deliberately leaves behind.
beforeEach(async () => {
    await rm(syncStatePath, { force: true });
});

// The regression this whole shape exists for: pairing a second sandbox used to overwrite the one config entry,
// dropping the first sandbox's folder, ssh alias and file-sync session.
describe("upsertPairing", () => {
    it("adds a second sandbox without disturbing the first", async () => {
        await upsertPairing(local);
        await upsertPairing(web);

        expect((await readState()).pairings).toEqual([local, web]);
    });

    it("replaces the entry for a sandbox already paired, rotating its token in place", async () => {
        await upsertPairing(local);
        await upsertPairing(web);
        await upsertPairing({ ...local, syncToken: "ist_rotated" });

        const { pairings } = await readState();
        expect(pairings.map((held) => held.sandboxId)).toEqual([web.sandboxId, local.sandboxId]);
        expect(pairings.find((held) => held.sandboxId === local.sandboxId)?.syncToken).toBe("ist_rotated");
    });

    // A file that EXISTS and does not read is a real fault, not an empty machine: read as empty, it stops sync, and the
    // next write would persist that emptiness over whatever the user still had paired.
    it.each([JSON.stringify({ pairing: local }), "{ not json"])("refuses %s rather than reading it as an empty machine, and leaves it as it was", async (text) => {
        await writeFile(syncStatePath, text, "utf8");
        await expect(readState()).rejects.toThrow(SyntaxError);
        await expect(upsertPairing(web)).rejects.toThrow(SyntaxError);
        expect(await readFile(syncStatePath, "utf8")).toBe(text);
    });
});


// Where a pairing's files go is held to two shapes on the way in AND on the way out: /work (absent, as every pairing
// made before project folders), or one project folder under it, which only a project pairing may name.
describe("a pairing's remote dir", () => {
    const project = {
        ...pairing("sandbox-5a1b2c3d4e5f-intentic-dev", "/home/dev/code/my-app"),
        remoteDir: `${WORKSPACE_ROOT}/my-app`,
        project: true as const,
    };

    it("round-trips a project pairing and leaves a pairing without one on /work", async () => {
        await upsertPairing(local);
        await upsertPairing(project);

        expect((await readState()).pairings).toEqual([local, project]);
    });

    it.each([
        ["a folder outside /work", { remoteDir: "/etc", project: true }, `remoteDir "/etc" is neither /work nor /work/<name>`],
        [
            "a folder deeper than one level",
            { remoteDir: `${WORKSPACE_ROOT}/my-app/src`, project: true },
            `remoteDir "${WORKSPACE_ROOT}/my-app/src" is neither`,
        ],
        [
            "a name the sandbox keeps for itself",
            { remoteDir: `${WORKSPACE_ROOT}/public`, project: true },
            `remoteDir "${WORKSPACE_ROOT}/public" is neither`,
        ],
        ["the state dir", { remoteDir: `${WORKSPACE_ROOT}/.intentic`, project: true }, `remoteDir "${WORKSPACE_ROOT}/.intentic" is neither`],
        ["a project flag on /work itself", { project: true }, "is a project pairing but syncs /work, not a project folder under /work"],
        [
            "a project folder without the project flag",
            { remoteDir: `${WORKSPACE_ROOT}/my-app` },
            `syncs ${WORKSPACE_ROOT}/my-app, which only a project pairing may`,
        ],
        ["a project flag that is not true", { remoteDir: `${WORKSPACE_ROOT}/my-app`, project: false }, "is malformed"],
    ])("refuses a state file holding %s, whole, when it is read", async (_what, placement, said) => {
        await writeFile(syncStatePath, JSON.stringify({ pairings: [local, { ...web, ...placement }] }));

        await expect(readState()).rejects.toThrow(said);
        await expect(readState()).rejects.toThrow(SyntaxError);
    });

    it("refuses to write one, leaving the file as it was", async () => {
        await upsertPairing(local);

        await expect(upsertPairing({ ...web, remoteDir: "/work/refs", project: true })).rejects.toThrow(
            `the pairing for ${web.sandboxId} remoteDir "/work/refs" is neither /work nor /work/<name>`,
        );
        expect((await readState()).pairings).toEqual([local]);
    });
});

// A pairing reached through this machine's Docker engine names the container its folder is written into, so that name
// is held to a sandbox container's on the way in and out, and only a project pairing may be one (endpoint.ts).
describe("a pairing reached through Docker", () => {
    const project = {
        ...pairing("sandbox-5a1b2c3d4e5f-intentic-dev", "/home/dev/code/my-app"),
        remoteDir: `${WORKSPACE_ROOT}/my-app`,
        project: true as const,
    };
    const throughDocker = { ...project, transport: "docker" as const, container: "intentic-sandbox-sandbox-5a1b2c3d4e5f" };

    it("round-trips a project pairing with its container", async () => {
        await upsertPairing(local);
        await upsertPairing(throughDocker);

        expect((await readState()).pairings).toEqual([local, throughDocker]);
    });

    it.each([
        [
            "a workspace pairing",
            { ...local, transport: "docker", container: "intentic-sandbox-sandbox-0738cd6b5027" },
            "reaches its sandbox through Docker, which only a project pairing may",
        ],
        ["no container", { ...project, transport: "docker" }, "reaches its sandbox through Docker but names no sandbox container (undefined)"],
        [
            "a container that is not a sandbox's",
            { ...project, transport: "docker", container: "postgres" },
            `names no sandbox container ("postgres")`,
        ],
        [
            "a container name docker would not take",
            { ...project, transport: "docker", container: "intentic-sandbox-a;rm" },
            "names no sandbox container",
        ],
    ])("refuses a state file holding %s, whole, when it is read", async (_what, held, said) => {
        await writeFile(syncStatePath, JSON.stringify({ pairings: [web, held] }));

        await expect(readState()).rejects.toThrow(said);
    });

    // A transport a later release wrote is not a reason to stop syncing: it reads as ssh, which reaches every sandbox.
    it("keeps a pairing whose transport this build has no word for, and reaches it over ssh", async () => {
        await writeFile(syncStatePath, JSON.stringify({ pairings: [{ ...throughDocker, transport: "vm" }] }));

        const [held] = (await readState()).pairings;
        expect(held?.localDir).toBe(project.localDir);
        expect(pairingTransport(held ?? throughDocker)).toBe("ssh");
    });
});

// (2026-10-05) What is the SANDBOX's, said on its pairing, and kept on disk so a restarted agent still knows.
describe("a sandbox's fate on its pairing", () => {
    const folder = {
        ...local,
        localDir: "/home/dev/code/blog",
        remoteDir: `${WORKSPACE_ROOT}/blog`,
        project: true as const,
        transport: "docker" as const,
        container: "intentic-sandbox-sandbox-0738cd6b5027",
    };

    it("marks and clears a sandbox gone on its pairing, and on no other sandbox's", async () => {
        await upsertPairing(folder);
        await upsertPairing(web);

        await setSandboxGone(local.sandboxId, { since: 10, checkedAt: 20, by: "edge" });
        expect((await readState()).pairings.map((held) => [held.sandboxId, held.goneSince, held.goneBy])).toEqual([
            [local.sandboxId, 10, "edge"],
            [web.sandboxId, undefined, undefined],
        ]);

        await setSandboxGone(local.sandboxId, undefined);
        // Cleared without a trace, not written as nulls.
        expect(await readFile(syncStatePath, "utf8")).not.toContain("gone");
    });

    it("moves a sandbox's docker pairing onto ssh, which the file still accepts", async () => {
        await upsertPairing(folder);
        await moveSandboxToSsh(local.sandboxId);
        const moved = (await readState()).pairings[0];
        expect(moved?.transport).toBeUndefined();
        expect(moved?.container).toBeUndefined();
        expect(moved === undefined ? undefined : pairingTransport(moved)).toBe("ssh");
    });
});

// (2026-10-21) FOLDERS NO LONGER ATTACH TO ONE SANDBOX PER COMPUTER. A file an older agent wrote still holds that
// sandbox's folderless pairing and the folders attached to it: none of them is read, the first retirement takes them out
// of the file and says each once, and every other pairing carries on untouched.
describe("the pairings of one sandbox per computer", () => {
    const host = { sandboxUrl: "https://sandbox-7953ae151fa4.intentic.dev", sandboxId: "sandbox-7953ae151fa4-intentic-dev", mode: "sync", projectsHost: true, syncToken: "ist_host" };
    const attached = {
        ...host,
        projectsHost: undefined,
        key: `${host.sandboxId}~shop`,
        localDir: "/home/dev/code/shop",
        remoteDir: `${WORKSPACE_ROOT}/shop`,
        project: true,
        deliver: "auto",
        transport: "docker",
        container: "intentic-sandbox-sandbox-7953ae151fa4",
    };

    it("are never read, so nothing syncs them, and the rest are", async () => {
        await writeFile(syncStatePath, JSON.stringify({ pairings: [host, attached, web] }));
        expect((await readState()).pairings).toEqual([web]);
    });

    it("are taken out of the file once, each said in a line, and leave nothing to say a second time", async () => {
        await writeFile(syncStatePath, JSON.stringify({ pairings: [host, attached, web] }));
        const said: string[] = [];
        const retired = await retireLegacyPairings((line) => said.push(line));
        expect(retired.map((legacy) => legacy.kind)).toEqual(["projects-host", "attached"]);
        expect(said).toHaveLength(2);
        expect(said[1]).toContain("/home/dev/code/shop stopped syncing");
        expect(said[1]).toContain(`${WORKSPACE_ROOT}/shop`);
        expect(JSON.parse(await readFile(syncStatePath, "utf8"))).toEqual({ pairings: [web] });
        expect(await retireLegacyPairings((line) => said.push(line))).toEqual([]);
        expect(said).toHaveLength(2);
    });

});

// (2026-10-20) The pause markers of the builds before holds.ts are read as the facts they stood for, never as a pause of
// their own: the swap's as a swap under way (cleared by the watcher's next reading of ic), the container's as away, the
// drive's as its reading. The unreachable hour and "gone" say nothing more than the clock and the mark beside them.
describe("a pairing written before holds", () => {
    it("reads each pause marker as the fact it stood for, and drops it at the next write", async () => {
        await writeFile(
            syncStatePath,
            JSON.stringify({
                pairings: [
                    {
                        ...local,
                        fileSyncAutoPaused: true,
                        fileSyncSwapPaused: true,
                        fileSyncPausedFor: "container-trashed",
                        fileSyncLowDisk: { since: 1, freeBytes: 2, totalBytes: 3, paused: ["intentic-x"] },
                    },
                    { ...web, fileSyncPausedFor: "gone", goneSince: 5 },
                ],
            }),
        );
        const [held, gone] = (await readState()).pairings;
        expect(held).toEqual({ ...local, swapSince: expect.any(Number), containerAway: "trashed", lowDisk: { since: 1, freeBytes: 2, totalBytes: 3 } });
        expect(gone).toEqual({ ...web, goneSince: 5 });
        await setMirrorOff(web.sandboxId, true);
        expect(await readFile(syncStatePath, "utf8")).not.toContain("fileSync");
    });
});

// The opposite answer for a port an agent's own job holds, which the mirror leaves off every device by default: held
// the same way, and never in both lists at once.
describe("setPortIncluded", () => {
    it("mirrors one agent's port here, stops ignoring it, and is dropped again by ignoring it", async () => {
        await upsertPairing(local);
        await setPortIgnored(local.sandboxId, 7878, true);
        await setPortIncluded(local.sandboxId, 7878, true);
        const included = (await readState()).pairings[0];
        expect([included?.includedPorts, included?.ignoredPorts]).toEqual([[7878], undefined]);

        await setPortIgnored(local.sandboxId, 7878, true);
        const ignored = (await readState()).pairings[0];
        expect([ignored?.includedPorts, ignored?.ignoredPorts]).toEqual([undefined, [7878]]);

        await setPortIgnored(local.sandboxId, 7878, false);
        expect((await readState()).pairings[0]).toEqual(local);
    });
});
