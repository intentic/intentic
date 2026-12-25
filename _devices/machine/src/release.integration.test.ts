import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { asideOf, isLeftover, vacate, versionOf } from "./release.js";

// Leftovers are what a finished swap, an extracted tarball or a binary moved aside leaves. Kept: a versioned part file (the
// next attempt resumes it), Mutagen's agents bundle, `.previous` (what undoes an update whose agent keeps crashing, dropped
// only by that agent's own trial), and every file of the keyring, which is `keyring upgrade`'s alone.
test("a sweep of bin/ names leftovers only, never a working file, a way back or the keyring's", () => {
    const leftovers = [
        "intentic-machine.exe.old", "intentic-machine.old", "intentic-launch.exe.old", "intentic-launch.exe.tmp", "mutagen.exe.old", "mutagen.tar.gz",
        basename(asideOf("intentic-launch.exe.previous", 1_729_500_000_000)),
        basename(asideOf("intentic-machine.previous", 1)),
        basename(asideOf("intentic-machine.exe", 1_729_500_000_000)),
    ];
    const kept = [
        "intentic-machine.exe", "intentic-machine", "intentic-launch.exe", "mutagen.exe", "mutagen-agents.tar.gz", "upgrade.lock",
        "intentic-machine.exe.new-1.305.0", "intentic-machine.exe.part-1.305.0.exe",
        "intentic-machine.exe.previous", "intentic-machine.previous", "intentic-launch.exe.previous", "intentic-launch.exe.previous.old-",
        "intentic-keyring", "intentic-askpass.exe", "intentic-keyring.exe.old", "intentic-keyring.previous", "intentic-keyring.exe.new-1.400.0",
        basename(asideOf("intentic-keyring.exe.previous", 1)),
    ];
    expect([...leftovers, ...kept].filter((name) => isLeftover(name))).toEqual(leftovers);
});

describe.skipIf(process.platform === "win32")("versionOf", () => {
    const script = (body: string): string => {
        const path = join(mkdtempSync(join(tmpdir(), "probe-")), "agent");
        writeFileSync(path, `#!/bin/sh\n${body}\n`);
        chmodSync(path, 0o755);
        return path;
    };

    // A captive-portal page or a truncated body downloads fine and must never become the agent.
    it("reads the bare version a working agent prints, and none from a file that will not run, fails, or answers anything else", () => {
        expect(versionOf(script(`echo 1.305.0`))).toBe("1.305.0");
        const path = join(mkdtempSync(join(tmpdir(), "probe-")), "agent");
        writeFileSync(path, "<html>sign in to the wifi</html>");
        chmodSync(path, 0o755);
        expect(versionOf(path)).toBeUndefined();
        expect(versionOf(script(`echo 1.305.0; exit 1`))).toBeUndefined();
        expect(versionOf(script(`echo hello`))).toBeUndefined();
    });
});

// Windows neither deletes nor replaces a file a process still runs from, but renames it: the delete's refusal is played
// here by `remove`, since nothing on this side of a test holds a file that way.
describe("vacate", () => {
    const held = (code: string) => async (): Promise<void> => await Promise.reject(Object.assign(new Error(`${code}: unlink`), { code }));
    const keptCopy = (): string => {
        const path = join(mkdtempSync(join(tmpdir(), "vacate-")), "intentic-launch.exe.previous");
        writeFileSync(path, "the launcher the keyring runs from");
        return path;
    };

    it("deletes a file nothing holds", async () => {
        const path = keptCopy();
        await vacate(path);
        expect(readdirSync(dirname(path))).toEqual([]);
    });

    // EFAULT is what the compiled agent's Bun answered for the keyring launcher's `.previous` on a real Windows machine.
    it("moves a file a running process holds aside, under a name bin/'s sweep removes later, whatever errno says so", async () => {
        for (const code of ["EPERM", "EBUSY", "EACCES", "EFAULT"]) {
            const path = keptCopy();
            await vacate(path, held(code));
            expect(existsSync(path), code).toBe(false);
            const [aside, ...rest] = readdirSync(dirname(path));
            expect(rest, code).toEqual([]);
            expect(isLeftover(aside ?? ""), aside).toBe(true);
            expect(readFileSync(join(dirname(path), aside ?? ""), "utf8")).toBe("the launcher the keyring runs from");
        }
    });

    it("throws when the file can be neither deleted nor moved aside, saying both", async () => {
        // a path whose parent is gone: the move is refused as well as the delete
        const path = join(mkdtempSync(join(tmpdir(), "vacate-")), "missing", "intentic-launch.exe.previous");
        await expect(vacate(path, held("EIO"))).rejects.toThrow(/ENOENT.*deleting it first: EIO/u);
    });
});
