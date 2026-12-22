import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createPaneLog, createPaneRenderer, paneEnd } from "../pane-log-clean.js";

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pane-log-clean-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("createPaneLog", () => {
    const opened = async () => {
        const file = join(dir, "pane.log");
        const renderer = createPaneRenderer({ cols: 80, rows: 5, scrollback: 1000 });
        const log = createPaneLog(file, renderer);
        const print = async (text: string): Promise<string> => {
            await renderer.write(Buffer.from(text));
            await log.persist();
            return await readFile(file, "utf8");
        };
        expect(await print("line\r\n".repeat(100))).toBe("line\n".repeat(100));
        return { file, renderer, print };
    };

    it("adds to the file in place, and shortens it when the screen does", async () => {
        const { file, renderer, print } = await opened();
        const { ino } = await stat(file);
        expect(await print("more\r\nand more")).toBe(`${"line\n".repeat(100)}more\nand more\n`);
        expect(await print("\r\x1b[2K\x1b[A\x1b[2Kshort")).toBe(`${"line\n".repeat(100)}short\n`);
        expect(await readFile(file, "utf8")).toBe(renderer.render());
        expect((await stat(file)).ino).toBe(ino);
    });

    it("writes the file whole again after the logs prune cut or removed it", async () => {
        const { file, renderer, print } = await opened();
        await truncate(file, 40);
        expect(await print("after a cut\r\n")).toBe(renderer.render());
        await rm(file);
        expect(await print("after a removal\r\n")).toBe(renderer.render());
    });
});

const hasTmux = requires(spawnSync("sh", ["-c", "command -v tmux"]).status === 0, "tmux on PATH");

describe.skipIf(!hasTmux.runs)(hasTmux.title("paneEnd"), () => {
    const tmux = (...args: string[]): string => spawnSync("tmux", ["-S", join(dir, "tmux.sock"), "-f", "/dev/null", ...args], { encoding: "utf8" }).stdout.trim();
    afterEach(() => {
        tmux("kill-server");
    });

    // A pane kept after its command ends, as every agent command's is, and what the hooks tell the cleaner about it.
    const pane = (command: string): (() => boolean) => {
        tmux("new-session", "-d", "-s", "keep", "sleep 60", ";", "set-option", "-g", "remain-on-exit", "on");
        const pid = tmux("new-window", "-d", "-P", "-F", "#{pane_pid}", "-t", "keep:", command);
        const ended = paneEnd(Number(pid));
        if (ended === undefined) {
            throw new Error(`no pane to watch: pid ${pid}`);
        }
        return ended;
    };

    it("holds once the pane's command has ended, though tmux keeps the pane and its pipe", async () => {
        const ended = pane("sleep 1");
        expect(ended()).toBe(false);
        await waitFor(() => expect(ended()).toBe(true), { timeout: 5000 });
    });

    it("holds with tmux, which ends the pane with its own process and not with one left behind", async () => {
        const ended = pane("trap '' HUP; (trap '' HUP; sleep 5) & sleep 0.5");
        await waitFor(() => expect(ended()).toBe(true), { timeout: 3000 });
        await waitFor(() => expect(tmux("list-panes", "-s", "-t", "keep", "-F", "#{pane_dead}")).toContain("1"), { timeout: 1000 });
    });

    it("answers nothing for a server whose hooks name no process", () => {
        expect(paneEnd(Number(undefined))).toBeUndefined();
    });
});
