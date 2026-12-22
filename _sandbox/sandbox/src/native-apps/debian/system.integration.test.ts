import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processTable } from "./system.js";

let root = "";

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "process-table-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const stat = (pid: number): string => `${pid} (an app) S 1 ${pid} ${pid} 0 -1`;

const alive = async (pid: number): Promise<void> => {
    await mkdir(join(root, String(pid)));
    await writeFile(join(root, String(pid), "stat"), stat(pid));
    await writeFile(join(root, String(pid), "cmdline"), `/usr/bin/app\0--flag\0`);
    await symlink("/usr/bin/app", join(root, String(pid), "exe"));
};

describe("processTable", () => {
    test("leaves out a process that ends between the open of its file and the read", async () => {
        await alive(10);
        // An open file of a process that has ended since answers a read with ESRCH, not ENOENT, and so does opening it
        // again through this one's descriptor: the lost race, held still.
        const child = spawn("sleep", ["60"]);
        await once(child, "spawn");
        const held = await open(`/proc/${String(child.pid)}/stat`);
        try {
            child.kill("SIGKILL");
            await once(child, "exit");
            await mkdir(join(root, "11"));
            await symlink(`/proc/${process.pid}/fd/${held.fd}`, join(root, "11", "stat"));
            await alive(12);
            await rm(join(root, "12", "cmdline"));
            await symlink(`/proc/${process.pid}/fd/${held.fd}`, join(root, "12", "cmdline"));

            expect((await processTable(root)).toSorted((one, other) => one.pid - other.pid)).toEqual([
                { pid: 10, parent: 1, group: 10, exe: "/usr/bin/app", argv: ["/usr/bin/app", "--flag"] },
                { pid: 12, parent: 1, group: 12, exe: "/usr/bin/app", argv: [] },
            ]);
        } finally {
            await held.close();
        }
    });
});
