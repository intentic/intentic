import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { constants, createZstdCompress } from "node:zlib";
import { mapPool } from "@intentic/base/async";
import { spawnAs } from "../../workload/workload-class.js";

/* AN INSTALLED PACKAGE MADE INTO ITS .deb AGAIN (2026-12-27), for another sandbox of the owner's: Discord, Slack and the
 * like come as a file from their maker, never from Debian, so there is no name to install them by there, and the file is
 * long gone. As `dpkg-repack` does it (which is not in the image): the files dpkg says the package put down, as they are
 * now, under the control fields and the maintainer scripts dpkg kept of it. Installed from there with apt like any .deb,
 * so its dependencies come from Debian and removing it is an ordinary removal. */

// What dpkg keeps of an installed package beside its fields, less `md5sums`: a file changed or left out since would fail it.
const SCRIPTS = ["preinst", "postinst", "prerm", "postrm", "config", "templates", "triggers", "shlibs", "symbols", "conffiles"];
// What `dpkg-query -s` adds to a package's own fields once it is installed.
const INSTALLED_FIELDS = /^(Status|Conffiles|Config-Version):/u;

/** A package's control fields out of `dpkg-query -s`, without what only an installed one has. Pure. */
export const controlOf = (status: string): string => {
    const kept: string[] = [];
    let dropping = false;
    for (const line of status.trimEnd().split("\n")) {
        dropping = INSTALLED_FIELDS.test(line) || (dropping && /^\s/u.test(line));
        if (!dropping) {
            kept.push(line);
        }
    }
    return `${kept.join("\n")}\n`;
};

/** One member's header in an `ar` archive, which a .deb is. Pure. */
export const arHeader = (name: string, size: number): Buffer =>
    Buffer.from(`${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(size).padEnd(10)}\`\n`, "latin1");

// Ranked as an install is. What it says beside its output is let go: its exit code tells the same.
const started = (command: string, args: readonly string[], signal: AbortSignal) => {
    const child = spawnAs({ class: "install" }, command, args, { signal, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } });
    child.stderr.resume();
    return child;
};

const ended = async (child: ChildProcess, what: string): Promise<void> => {
    const [code] = (await once(child, "close")) as [number | null];
    if (code !== 0) {
        throw new Error(`${what} failed (exit ${String(code)})`);
    }
};

const output = async (command: string, args: readonly string[], signal: AbortSignal): Promise<string> => {
    const child = started(command, args, signal);
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
    });
    await ended(child, command);
    return text;
};

// The package's own paths that are still there. A folder this machine has as a link (`/lib` into `/usr`) is left to the
// machine the package lands on, and so is one dpkg names but the image left out (documentation).
const pathsOf = async (listed: string): Promise<string[]> => {
    const paths = [...new Set(listed.split("\n").filter((line) => line.startsWith("/") && line !== "/."))];
    const parents = new Set(paths.map((path) => path.slice(0, path.lastIndexOf("/"))));
    const standing = new Set<string>();
    await mapPool(paths, 64, async (path) => {
        // gone, or never installed: not in the package this makes.
        const found = await lstat(path).catch(() => undefined);
        if (found !== undefined && !(found.isSymbolicLink() && parents.has(path))) {
            standing.add(path);
        }
    });
    return paths.filter((path) => standing.has(path));
};

// tar's own archive of the control folder, small enough to hold.
const controlTar = async (dir: string, signal: AbortSignal): Promise<Buffer> => {
    const child = started("tar", ["-C", dir, "--owner=0", "--group=0", "--numeric-owner", "-cf", "-", "."], signal);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    await ended(child, "tar");
    return Buffer.concat(chunks);
};

const fillControl = async (dir: string, name: string, signal: AbortSignal): Promise<void> => {
    await writeFile(join(dir, "control"), controlOf(await output("dpkg-query", ["-s", name], signal)));
    const kept = (await output("dpkg-query", ["--control-list", name], signal)).split("\n").filter((file) => SCRIPTS.includes(file));
    for (const file of kept) {
        const path = (await output("dpkg-query", ["--control-path", name, file], signal)).trim();
        if (path !== "" && basename(path).endsWith(`.${file}`)) {
            // With its mode: dpkg runs the scripts as they are.
            await copyFile(path, join(dir, file));
        }
    }
};

const MAGIC = "!<arch>\n";
const FORMAT = "2.0\n";
const DATA = "data.tar.zst";
const AR_HEADER = 60;
const even = (size: number): string => (size % 2 === 0 ? "" : "\n");

/** Writes the installed package `name` to `file` as a .deb. `scratch` is a folder of the caller's to work in. */
export const repackDeb = async (name: string, file: string, scratch: string, signal: AbortSignal): Promise<void> => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, "control-"));
    try {
        await fillControl(work, name, signal);
        const control = await controlTar(work, signal);
        const paths = await pathsOf(await output("dpkg-query", ["-L", name], signal));
        const list = join(scratch, "files");
        await writeFile(list, paths.map((path) => `.${path}\0`).join(""));
        const head = Buffer.concat([
            Buffer.from(MAGIC, "latin1"),
            arHeader("debian-binary", FORMAT.length),
            Buffer.from(FORMAT, "latin1"),
            arHeader("control.tar", control.length),
            control,
            Buffer.from(even(control.length), "latin1"),
        ]);
        const start = head.length + AR_HEADER;
        await writeFile(file, Buffer.concat([head, arHeader(DATA, 0)]), { mode: 0o600 });
        const tar = started("tar", ["-C", "/", "--no-recursion", "--null", "--numeric-owner", "-T", list, "-cf", "-"], signal);
        const closed = ended(tar, "tar");
        // Fast rather than small: it is read once, by a sandbox that is waiting for it.
        const squeeze = createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 3 } });
        await Promise.all([closed, pipeline(tar.stdout, squeeze, createWriteStream(file, { flags: "r+", start }), { signal })]);
        const size = (await stat(file)).size - start;
        await appendFile(file, even(size));
        const target = await open(file, "r+");
        try {
            // Known only now.
            await target.write(arHeader(DATA, size), 0, AR_HEADER, head.length);
        } finally {
            await target.close();
        }
    } finally {
        await rm(work, { recursive: true, force: true });
        await rm(join(scratch, "files"), { force: true });
    }
};

const DEBIAN_NAMES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

/** What Debian calls this machine's processor, which a package made here is for. */
export const debianArchitecture = (): string => DEBIAN_NAMES[process.arch] ?? process.arch;
