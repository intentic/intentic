import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appOnScreen, showsApp } from "./on-screen-apps.js";

const ON_SCREEN = "/opt/intentic/_sandbox/sandbox/bin/on-screen";

describe("showsApp", () => {
    test.each([
        ["Steam, started by the windows-apps extension", ["/bin/sh", ON_SCREEN, "--x11", "sh", "/work/.intentic/player.sh", "steam"], true],
        ["an app the launcher opened", ["/bin/sh", ON_SCREEN, "discord"], true],
        ["the port asked for", ["/bin/sh", ON_SCREEN, "--devtools"], false],
        ["the usage", ["/bin/sh", ON_SCREEN], false],
        ["the app itself, whose shell already counts", ["/usr/bin/discord"], false],
        ["somebody reading the script", ["less", ON_SCREEN, "x"], false],
    ])("%s", (_what, argv, shows) => {
        expect(showsApp(argv)).toBe(shows);
    });
});

test("reads it off the process table, whoever started the app", async () => {
    const proc = mkdtempSync(join(tmpdir(), "on-screen-apps-"));
    const running = (pid: number, argv: readonly string[]): void => {
        const dir = join(proc, String(pid));
        mkdirSync(dir);
        writeFileSync(join(dir, "cmdline"), `${argv.join("\0")}\0`);
    };
    running(10, ["node", "server.js"]);
    expect(await appOnScreen(proc)).toBe(false);
    running(11, ["/bin/sh", ON_SCREEN, "--x11", "steam"]);
    expect(await appOnScreen(proc)).toBe(true);
});
