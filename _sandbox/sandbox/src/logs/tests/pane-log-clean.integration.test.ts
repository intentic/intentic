import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("a pane has ended once the process tmux started for it is gone, and a server that names none is never watched", () => {
    const child = spawnSync("true");
    expect(paneEnd(process.pid)?.()).toBe(false);
    expect(paneEnd(child.pid)?.()).toBe(true);
    expect(paneEnd(Number(undefined))).toBeUndefined();
});
