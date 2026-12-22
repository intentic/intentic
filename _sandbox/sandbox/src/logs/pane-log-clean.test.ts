import { createPaneRenderer, type PaneUpdate } from "./pane-log-clean.js";

// Feed raw byte chunks through the emulator and return the rendered plain text.
const feed = async (...chunks: string[]): Promise<string> => {
    const renderer = createPaneRenderer({ cols: 200, rows: 50, scrollback: 1000 });
    for (const chunk of chunks) {
        await renderer.write(Buffer.from(chunk, "utf8"));
    }
    return renderer.render();
};

describe("createPaneRenderer", () => {
    it("resolves the zsh line-editor / autosuggestion cursor dance to the final command", async () => {
        // The exact escape run a real ls -la keystroke redraw emits: erase, cursor-right 168, cursor-left 168.
        const raw = "\x1b[0m# \x1b[K\x1b[168C\x1b[1m\x1b[0m\x1b[168D\x1b[?1h\x1b=\x1b[?2004hls -la\n";
        expect(await feed(raw)).toBe("# ls -la\n");
    });

    it("drops the ESC-k tmux tab-title string (ST-terminated) instead of leaking its text", async () => {
        expect(await feed("\x1bk~/work\x1b\\total 24\n")).toBe("total 24\n");
    });

    it("drops the ESC-k title string when BEL-terminated", async () => {
        expect(await feed("\x1bkls -la\x07total 24\n")).toBe("total 24\n");
    });

    it("renders a full prompt + command + output session as clean lines", async () => {
        const raw =
            "\x1bk~/work\x1b\\" + // tmux tab title — dropped
            "\x1b]7;file://host/work\x1b\\" + // OSC-7 cwd — consumed by xterm
            "\x1b[1m\x1b[31m╭─root@host\x1b[0m /work\r\n" +
            "╰─# \x1b[Kls -la\r\n" +
            "total 8\r\n" +
            "drwxr-xr-x 2 root root 4096 .\r\n";
        expect(await feed(raw)).toBe("╭─root@host /work\n╰─# ls -la\ntotal 8\ndrwxr-xr-x 2 root root 4096 .\n");
    });

    it("leaves no ESC, CR, or leaked title characters", async () => {
        const out = await feed(
            "\x1bkls -la\x1b\\\x1b[0m\x1b[27m\x1b[24m\x1b[J╭─\x1b[1m\x1b[31mroot@host\x1b[00m /work\r\n" +
                "╰─# \x1b[Kls -la\x1b[?2004h\r\n" +
                "total 24\r\n" +
                "# exit\r\nexit\r\n",
        );
        expect(out.includes("\x1b")).toBe(false);
        expect(out.includes("\r")).toBe(false);
        expect(out).not.toContain("kls"); // the ESC-k title text must not leak
        expect(out).toContain("root@host /work");
        expect(out).toContain("# ls -la");
        expect(out).toContain("total 24");
        expect(out).toContain("# exit");
    });

    it("strips a title string split across chunk boundaries", async () => {
        expect(await feed("\x1bk~/wo", "rk\x1b\\done\n")).toBe("done\n");
    });

    it("reassembles a CSI escape split across chunk boundaries", async () => {
        expect(await feed("\x1b[31mred", "\x1b[0m done\n")).toBe("red done\n");
    });

    it("renders nothing for an empty stream", async () => {
        expect(await feed("")).toBe("");
    });
});

// What the file holds once an update is written to it.
const applied = (file: string, { keep, text }: PaneUpdate): string => Buffer.concat([Buffer.from(file).subarray(0, keep), Buffer.from(text)]).toString();

// A small deterministic generator (mulberry32), so a failing seed can be run again.
const randomOf = (seed: number) => {
    let state = seed;
    return (below: number): number => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
    };
};

describe("update", () => {
    // Everything a program can do to a screen that could disturb lines already written: overwriting, erasing, inserting,
    // deleting, scroll regions, clearing the scrollback, a full reset, the alternate screen.
    const moves: ((n: number) => string)[] = [
        (n) => `line ${String(n)}\r\n`,
        (n) => `\x1b[3${String(n % 8)}mcoloured ${String(n)} żółć 日本\x1b[0m\r\n`,
        (n) => "burst\r\n".repeat(n % 30),
        (n) => `wrapped ${"x".repeat(n % 90)}\r\n`,
        () => "\r\n\r\n\r\n",
        (n) => `\rprogress ${String(n)}%`,
        (n) => `\x1b[${String((n % 6) + 1)}A\x1b[2Kredrawn`,
        () => "\x1b[2J\x1b[H",
        () => "\x1b[3J",
        () => "\x1bc",
        (n) => `\x1b[H\x1b[${String((n % 3) + 1)}L`,
        (n) => `\x1b[H\x1b[${String((n % 3) + 1)}M`,
        () => "\x1b[2;4r\x1b[4;1H\r\n\r\nregion\x1b[r",
        () => "\x1b[H\x1bM\x1bM",
        () => "\x1b[?1049h\x1b[Hfull screen",
        () => "\x1b[?1049l",
        () => "\x1bktitle\x1b\\",
    ];

    it("leaves the file as a whole render would, whatever the pane printed between two updates", async () => {
        for (let seed = 1; seed <= 60; seed++) {
            const random = randomOf(seed);
            const renderer = createPaneRenderer({ cols: 40, rows: 6, scrollback: 5000 });
            let file = "";
            for (let step = 0; step < 60; step++) {
                for (let count = random(4); count >= 0; count--) {
                    await renderer.write(Buffer.from(moves[random(moves.length)]?.(random(1000)) ?? ""));
                }
                file = applied(file, renderer.update());
                expect({ seed, step, file }).toEqual({ seed, step, file: renderer.render() });
            }
        }
    });

    it("renders only the screen and what scrolled off since, however long the history is", async () => {
        const renderer = createPaneRenderer({ cols: 80, rows: 10, scrollback: 10_000 });
        await renderer.write(Buffer.from("history\r\n".repeat(9000)));
        expect(renderer.update().keep).toBe(0);
        await renderer.write(Buffer.from("one more\r\n"));
        const { keep, text } = renderer.update();
        expect(keep).toBe(8991 * "history\n".length);
        expect(text.split("\n").length).toBeLessThanOrEqual(12);
    });

    it("keeps the log to twice the scrollback, and always ends it with what the pane shows", async () => {
        const renderer = createPaneRenderer({ cols: 20, rows: 5, scrollback: 50 });
        let file = "";
        let longest = 0;
        for (let line = 0; line < 1000; line += 7) {
            await renderer.write(Buffer.from(Array.from({ length: 7 }, (_, at) => `l${String(line + at)}\r\n`).join("")));
            file = applied(file, renderer.update());
            longest = Math.max(longest, file.split("\n").length);
            expect(file.endsWith(renderer.render())).toBe(true);
        }
        expect(longest).toBeLessThanOrEqual(2 * 50 + 5 + 7 + 1);
    });
});
