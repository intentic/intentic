import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { listDistros, wslAbsent } from "./wsl.js";

// A wsl.exe of our own on PATH that writes down what it was asked, and answers `--status` as it is told.
let bin: string;
const path = process.env["PATH"];

const answering = async (status: number): Promise<void> => {
    const log = join(bin, "asked");
    await writeFile(log, "");
    await writeFile(
        join(bin, "wsl.exe"),
        `#!/bin/sh\necho "$*" >> '${log}'\n[ "$1" = --status ] && exit ${status}\nprintf 'Arch\\r\\ndocker-desktop\\r\\n'\n`,
    );
    await chmod(join(bin, "wsl.exe"), 0o755);
};
const asked = async (): Promise<string[]> => (await readFile(join(bin, "asked"), "utf8")).trim().split("\n");

beforeAll(async () => {
    bin = await mkdtemp(join(tmpdir(), "wsl-"));
    process.env["PATH"] = `${bin}${delimiter}${path ?? ""}`;
});
afterAll(async () => {
    process.env["PATH"] = path;
    await rm(bin, { recursive: true, force: true });
});

// On a PC whose Windows has the features for WSL and not WSL itself, any other wsl.exe command opens a window that offers
// to install it and holds the keyboard for a minute (seen on Windows 11, 2026-12-24).
it("asks a PC without WSL nothing but whether it is there", async () => {
    await answering(50);
    expect(await listDistros()).toBeUndefined();
    expect(await listDistros({ running: true })).toBeUndefined();
    expect(await asked()).toEqual(["--status", "--status"]);
});

it("lists the distros of a WSL it found, and does not look for it again", async () => {
    await answering(0);
    expect(await listDistros()).toEqual(["Arch"]);
    expect(await listDistros({ running: true })).toEqual(["Arch"]);
    expect(await wslAbsent()).toBe(false);
    expect(await asked()).toEqual(["--status", "-l -q", "-l -q --running"]);
});
