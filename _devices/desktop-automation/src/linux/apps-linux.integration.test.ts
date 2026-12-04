import { existsSync } from "node:fs";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxApps } from "./apps-linux.js";

/* The clipboard tools' exit status is the answer: a wl-copy that could not reach the compositor reported success. And a
   Wayland desktop that will not list windows says which desktop it is and what to do instead. */

const ENV_KEYS = ["PATH", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "SWAYSOCK", "I3SOCK"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

// Puts a fake tool first on PATH and answers the folder it is in.
const withTool = async (name: string, script: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "clip-tools-"));
    await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`);
    await chmod(join(dir, name), 0o755);
    process.env["PATH"] = `${dir}:/usr/bin:/bin`;
    return dir;
};

beforeEach(() => {
    process.env["WAYLAND_DISPLAY"] = "wayland-0";
    process.env["XDG_SESSION_TYPE"] = "wayland";
    delete process.env["SWAYSOCK"];
    delete process.env["I3SOCK"];
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = saved[key];
        }
    }
});

test("a clipboard tool that fails is a failure, with what it said", async () => {
    await withTool("wl-copy", `cat >/dev/null; echo "Failed to connect to a Wayland server" >&2; exit 1`);
    await expect(linuxApps.writeClipboard("secret")).rejects.toThrow('"wl-copy" could not set the clipboard: Failed to connect to a Wayland server');
});

test("a clipboard tool that leaves a copy of itself serving the text answers at its own exit", async () => {
    // As wl-copy does: read the text, fork a child that keeps stderr open, and exit 0. The child marks when it ends,
    // which must come after the write has answered.
    const dir = await withTool("wl-copy", `cat >/dev/null; (sleep 5; touch "$(dirname "$0")/child-ended") & exit 0`);
    await linuxApps.writeClipboard("text");
    expect(existsSync(join(dir, "child-ended"))).toBe(false);
});

test("GNOME on Wayland says it lists no windows, and what to do instead", async () => {
    process.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME";
    await expect(linuxApps.windows()).rejects.toThrow(/GNOME on Wayland gives no program a list of its windows.*Take a screenshot/);
    await expect(linuxApps.focusWindow("12")).rejects.toThrow(/GNOME on Wayland does not let a program focus another window/);
});
