import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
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

const IPC_HEADER = 14;

// A sway of `outputs` and `tree`, on a socket of its own that this process's environment names: the commands it was sent,
// one array for each round trip.
export const fakeSway = async (outputs: readonly unknown[], tree: unknown = { id: 1, nodes: [] }) => {
    const path = join(mkdtempSync(join(tmpdir(), "fake-sway-")), "sock");
    const trips: string[][] = [];
    const answers = (kind: number, payload: string): unknown => {
        if (kind !== 0) {
            return kind === 3 ? outputs : tree;
        }
        const commands = payload.split("; ");
        trips.push(commands);
        return commands.map((command) => (command.includes("refused") ? { success: false, error: "no such thing" } : { success: true }));
    };
    const server = createServer((socket) => {
        socket.on("data", (heard: Buffer) => {
            const kind = heard.readUInt32LE(10);
            const body = Buffer.from(JSON.stringify(answers(kind, heard.toString("utf8", IPC_HEADER))));
            const header = Buffer.from(heard.subarray(0, IPC_HEADER));
            header.writeUInt32LE(body.length, 6);
            // In two parts, as a long answer comes.
            socket.write(Buffer.concat([header, body.subarray(0, 5)]));
            setImmediate(() => socket.write(body.subarray(5)));
        });
        socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    stubEnv("SWAYSOCK", path);
    return { trips, close: () => server.close() };
};
