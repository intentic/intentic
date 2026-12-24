import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { ADMIN_NOT_CROSSING, ADMIN_NOT_WINDOWS, type AdminRunSeams, adminRunVerdict, realAdminRunSeams } from "./admin-run.js";
import { runCommand } from "../shell.js";
import { grantWith } from "../../device-testing.js";

// run_command's `admin` (2026-11-23): refused before anything starts where it cannot work, and otherwise the command
// handed to `intentic-remoted service admin-run`, whose status file says whether it ran. A shell script stands in for
// remoted here, so the whole path runs on Linux: what reaches remoted, how its status reads, and the answer the agent
// gets.

const scopes = (overrides: Partial<DeviceScopes> = {}): DeviceScopes => grantWith(["shell", "screen", "admin"], { roots: tmpdir(), ...overrides });

const NEVER: AdminRunSeams = {
    binary: () => Promise.reject(new Error("no remoted should be asked for")),
    statusFile: () => "/nonexistent",
    readStatus: () => Promise.resolve(undefined),
};
const windows = (seams: AdminRunSeams = NEVER) => ({ platform: "win32" as const, seams: () => seams });

test("off Windows, across into a distro, or with any switch it answers to off, nothing is asked of remoted", async () => {
    const whoami = { command: "whoami", admin: true };
    await expect(runCommand(whoami, scopes(), { platform: "linux", seams: () => NEVER })).rejects.toThrow(ADMIN_NOT_WINDOWS);
    await expect(runCommand({ ...whoami, in: "wsl" }, scopes(), windows())).rejects.toThrow(ADMIN_NOT_CROSSING);
    await expect(runCommand(whoami, scopes({ admin: "off" }), windows())).rejects.toThrow(/Run commands as administrator/);
    await expect(runCommand(whoami, scopes({ shell: "off" }), windows())).rejects.toThrow(/Run commands"/);
    await expect(runCommand({ command: "rm -rf C:\\Users", admin: true }, scopes(), windows())).rejects.toThrow(/Run destructive commands/);
});

test("a remoted that ended without a status fails the call, unless it was stopped at the deadline", () => {
    expect(adminRunVerdict(undefined, { timedOut: true, exitCode: null, stderr: "" })).toBeUndefined();
    expect(adminRunVerdict(undefined, { timedOut: false, exitCode: 2, stderr: "usage: …\nunknown argument" })).toContain("exit 2");
});

describe("through a stand-in remoted", () => {
    let dir = "";
    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), "admin-run-"));
    });
    afterAll(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    // Writes what it was asked to `seen`, then `status` to the status file, prints, and exits with `code`.
    const standIn = async (status: string, code: number): Promise<AdminRunSeams> => {
        const script = join(dir, `remoted-${String(code)}.sh`);
        await writeFile(
            script,
            `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/seen"\nwhile [ "$1" != "--status" ]; do shift; done\nprintf '%s\\n' '${status}' > "$2"\necho elevated out\necho elevated err >&2\nexit ${String(code)}\n`,
        );
        await chmod(script, 0o755);
        return { ...realAdminRunSeams(() => undefined), binary: () => Promise.resolve(script), statusFile: () => join(dir, `status-${String(code)}.json`) };
    };

    test("the command's output and exit code come back, on the sandbox's grant, and the status file is cleared", async () => {
        const seams = await standIn('{"ran":true,"exitCode":7}', 7);
        const result = await runCommand({ command: "Get-Service", admin: true, cwd: tmpdir(), grant: "GRANT" }, scopes(), windows(seams));
        expect(result).toMatchObject({ exitCode: 7, stdout: { text: "elevated out\n" }, stderr: { text: "elevated err\n" } });
        const status = join(dir, "status-7.json");
        // The grant is remoted's own flag, so it goes before the program.
        const seen = (await readFile(join(dir, "seen"), "utf8")).split("\n");
        expect(seen.slice(0, 9)).toEqual(["service", "admin-run", "--status", status, "--cwd", tmpdir(), "--grant", "GRANT", "--"]);
        expect(seen).toContain("Get-Service");
        await expect(readFile(status, "utf8")).rejects.toThrow();
    });

    test("a command that did not run fails the call with remoted's reason in words", async () => {
        const seams = await standIn('{"ran":false,"reason":"not-installed","error":"no service"}', 125);
        await expect(runCommand({ command: "Get-Service", admin: true, cwd: tmpdir() }, scopes(), windows(seams))).rejects.toThrow(/Remote access/);
        expect(await readFile(join(dir, "seen"), "utf8")).not.toContain("--grant");
    });
});
