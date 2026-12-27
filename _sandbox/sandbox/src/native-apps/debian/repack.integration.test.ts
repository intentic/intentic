import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { repackDeb } from "./repack.js";

const run = promisify(execFile);

let root = "";

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "repack-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

// A small package every Debian has.
const PACKAGE = "hostname";

describe("repackDeb", () => {
    test("makes a .deb dpkg reads, with the installed package's fields and files, and leaves nothing beside it", async () => {
        const file = join(root, "program.deb");
        const scratch = join(root, "scratch");
        await repackDeb(PACKAGE, file, scratch, new AbortController().signal);

        const { stdout: field } = await run("dpkg-deb", ["-f", file, "Package"]);
        expect(field.trim()).toBe(PACKAGE);
        const { stdout: status } = await run("dpkg-deb", ["-f", file]);
        expect(status).not.toContain("Status:");
        const out = join(root, "out");
        await mkdir(out);
        await run("dpkg-deb", ["-x", file, out]);
        const program = (await run("dpkg-query", ["-L", PACKAGE])).stdout.split("\n").find((path) => path.endsWith("bin/hostname")) ?? "";
        expect(await readFile(join(out, program))).toEqual(await readFile(program));
        expect(await readdir(scratch)).toEqual([]);
    });

    test("fails for a package that is not installed", async () => {
        await expect(
            repackDeb("no-such-package-here", join(root, "program.deb"), join(root, "scratch"), new AbortController().signal),
        ).rejects.toThrow("dpkg-query failed");
    });
});
