import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kernelLogRefused, readKernelLog } from "./kernel-oom.js";

/* Reading the ring: /dev/kmsg without blocking, dmesg where there is none, and nothing (with the reason) where neither. */

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kernel-oom-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("records read from a kmsg device come back as lines, and an empty ring is no lines rather than a failure", async () => {
    const kmsg = join(dir, "kmsg");
    await writeFile(kmsg, "6,1,1000,-;first\n SUBSYSTEM=memory\n3,2,2000,-;second\n");
    expect(readKernelLog({ kmsgPath: kmsg })).toEqual({
        source: "kmsg",
        lines: [
            { bootUs: 1000, text: "first" },
            { bootUs: 2000, text: "second" },
        ],
    });
    await writeFile(kmsg, "");
    expect(readKernelLog({ kmsgPath: kmsg })).toEqual({ source: "kmsg", lines: [] });
});

test("with no /dev/kmsg, dmesg is read; with neither, the reason is said and nothing throws", () => {
    const missing = join(dir, "no-kmsg");
    expect(readKernelLog({ kmsgPath: missing, dmesg: () => "[    1.000002] hello\n" })).toEqual({ source: "dmesg", lines: [{ bootUs: 1_000_002, text: "hello" }] });
    const none = readKernelLog({
        kmsgPath: missing,
        dmesg: () => {
            throw Object.assign(new Error("dmesg: read kernel buffer failed: Operation not permitted"), { code: "EPERM" });
        },
    });
    expect(none).toEqual({ source: "none", lines: [], problem: "/dev/kmsg: ENOENT; dmesg: EPERM" });
});

test("a kernel that keeps its log from this process is not asked through dmesg, and one that does not is", async () => {
    const restrict = join(dir, "dmesg_restrict");
    const status = join(dir, "status");
    const refused = async (restricted: string, capabilities: string): Promise<boolean> => {
        await writeFile(restrict, restricted);
        await writeFile(status, `Name:\tnode\nCapEff:\t${capabilities}\nSeccomp:\t2\n`);
        return kernelLogRefused(restrict, status);
    };
    // What a plain container holds.
    expect(await refused("1\n", "00000000a80425fb")).toBe(true);
    // With CAP_SYSLOG, with CAP_SYS_ADMIN, and where the host restricts nothing.
    expect(await refused("1\n", "00000004a80425fb")).toBe(false);
    expect(await refused("1\n", "00000000a82425fb")).toBe(false);
    expect(await refused("0\n", "00000000a80425fb")).toBe(false);
    // Neither file there: nothing is known, so dmesg is asked.
    expect(kernelLogRefused(join(dir, "none"), join(dir, "none"))).toBe(false);

    expect(readKernelLog({ kmsgPath: join(dir, "no-kmsg"), refused: () => true })).toEqual({
        source: "none",
        lines: [],
        problem: "/dev/kmsg: ENOENT; dmesg: kept from this sandbox by kernel.dmesg_restrict",
    });
});
