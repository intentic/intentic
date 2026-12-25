import { existsSync } from "node:fs";
import { join } from "node:path";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { fakeTools, stubWayland } from "../fake-tools.testing.js";
import { linuxApps } from "./apps-linux.js";

/* The clipboard tools' exit status is the answer: a wl-copy that could not reach the compositor reported success. */

const withWlCopy = (script: string): string => {
    const dir = fakeTools({ "wl-copy": script });
    stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    return dir;
};

beforeEach(() => stubWayland());
afterEach(() => unstubAllEnvs());

test("a clipboard tool that fails is a failure, with what it said", async () => {
    withWlCopy(`cat >/dev/null; echo "Failed to connect to a Wayland server" >&2; exit 1`);
    await expect(linuxApps.writeClipboard("secret")).rejects.toThrow('"wl-copy" could not set the clipboard: Failed to connect to a Wayland server');
});

test("a clipboard tool that leaves a copy of itself serving the text answers at its own exit", async () => {
    // As wl-copy does: read the text, fork a child that keeps stderr open, and exit 0. The child marks when it ends,
    // which must come after the write has answered.
    const dir = withWlCopy(`cat >/dev/null; (sleep 5; touch "$(dirname "$0")/child-ended") & exit 0`);
    await linuxApps.writeClipboard("text");
    expect(existsSync(join(dir, "child-ended"))).toBe(false);
});
