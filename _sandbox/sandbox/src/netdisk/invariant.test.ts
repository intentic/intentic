import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilitiesStore } from "../capabilities/capabilities-store.js";
import { checks } from "./invariant.js";
import { parseMountinfo } from "./mountinfo.js";

// The access check is the safety property of the subsystem, tested against real mountinfo lines, not an assumed shape.

const store = (capabilities: Capability[]): CapabilitiesStore => ({ list: async () => capabilities }) as unknown as CapabilitiesStore;

const disk = (id: string, access: "read" | "readwrite"): Capability =>
    ({
        id,
        kind: "netdisk",
        config: { provider: "smb", server: "nas", share: id, username: "u", access, version: "auto", autoMount: "on" },
    }) as Capability;

const line = (id: string, flag: "ro" | "rw"): string =>
    `3001 2857 0:210 / /mnt/netdisk/${id} ${flag},relatime - cifs //nas/${id} ${flag},vers=3.1.1,soft`;

const run = async (deps: Parameters<typeof checks>[0], name: string): Promise<string | undefined> => {
    const check = checks(deps).find((candidate) => candidate.name === name);
    if (check === undefined) {
        throw new Error(`no check named ${name}`);
    }
    let failure: string | undefined;
    try {
        await check.run({
            moment: "sweep",
            fail: (message: string) => {
                failure = message;
                throw new Error(message);
            },
        });
    } catch {
        // The throw reports the violation; the message was already captured above.
    }
    return failure;
};

const ACCESS = "a-read-only-disk-is-mounted-read-only";
const STRAY = "nothing-under-the-disk-root-but-the-manifest's-disks";

test("a read-only disk that takes writes is reported; one that takes none, a read-write one, and one not mounted are not", async () => {
    const archive = store([disk("archive", "read"), disk("scratch", "readwrite"), disk("shut", "read")]);
    const failure = await run({ capabilities: archive, mounts: async () => parseMountinfo(line("archive", "rw")) }, ACCESS);
    expect(failure).toContain(`/mnt/netdisk/archive (netdisk "archive")`);
    const tmpfs = "3001 2857 0:210 / /mnt/netdisk/shut rw,relatime - tmpfs tmpfs rw";
    const mounts = async () => parseMountinfo([line("archive", "ro"), line("scratch", "rw"), tmpfs].join("\n"));
    expect(await run({ capabilities: archive, mounts }, ACCESS)).toBeUndefined();
});

test("a mount under the disk root the manifest never asked for is reported; the manifest's own are not", async () => {
    const mounts = async () => parseMountinfo([line("archive", "ro"), line("handmade", "rw")].join("\n"));
    const failure = await run({ capabilities: store([disk("archive", "read")]), mounts }, STRAY);
    expect(failure).toMatch(/\/mnt\/netdisk\/handmade \(cifs \/\/nas\/handmade\)/);
    expect(failure).not.toMatch(/archive/);
    expect(await run({ capabilities: store([disk("archive", "read"), disk("handmade", "readwrite")]), mounts }, STRAY)).toBeUndefined();
});
