import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubEnv } from "@intentic/testing/bun";

// A folder of stand-in programs, each a shell script by its name.
export const fakeTools = (tools: Readonly<Record<string, string>>): string => {
    const dir = mkdtempSync(join(tmpdir(), "fake-tools-"));
    for (const [name, script] of Object.entries(tools)) {
        writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    return dir;
};

// Makes this process a Wayland session's on `desktop`, with no X server and a session bus nothing listens on, so neither
// the machine's own desktop nor its portals answer for the test. Undone by unstubAllEnvs.
export const stubWayland = (desktop?: string): void => {
    stubEnv("WAYLAND_DISPLAY", "wayland-0");
    stubEnv("XDG_SESSION_TYPE", "wayland");
    stubEnv("DISPLAY", undefined);
    stubEnv("XDG_CURRENT_DESKTOP", desktop);
    stubEnv("DBUS_SESSION_BUS_ADDRESS", `unix:path=${join(tmpdir(), "no-such-session-bus")}`);
};
