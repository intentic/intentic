// A SCREEN NOBODY SEES, and what is on it. When a page is drawn is read off the screen itself, from outside of the engine:
// what an engine says of its own speed may be counted another way in the next one.
import { spawn } from "node:child_process";
import { openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";

const SIZE = "1400x1000x24";

export class Screen {
    readonly env: Readonly<Record<string, string>>;
    private readonly picture: number;
    private readonly row: number;
    private readonly begins: number;
    private readonly pixel = Buffer.alloc(4);

    private constructor(display: string, file: string) {
        this.env = { DISPLAY: `:${display}` };
        this.picture = openSync(file, "r");
        // Xvfb's file: a header as long as its first number says, colours of twelve bytes, rows of BGRX.
        const head = Buffer.alloc(100);
        readSync(this.picture, head, 0, head.length, 0);
        this.row = head.readUInt32BE(48);
        this.begins = head.readUInt32BE(0) + head.readUInt32BE(76) * 12;
    }

    /** One that is there for as long as this program. `folder` is where it keeps its picture. */
    static async open(folder: string): Promise<Screen> {
        const args = ["-displayfd", "3", "-screen", "0", SIZE, "-fbdir", folder, "-nolisten", "tcp"];
        const server = spawn("Xvfb", args, { stdio: ["ignore", "ignore", "ignore", "pipe"] });
        process.once("exit", () => server.kill());
        const display = await new Promise<string>((done, failed) => {
            (server.stdio[3] as Readable).once("data", (said: Buffer) => done(said.toString().trim()));
            server.once("error", failed);
            server.once("exit", (code) => failed(new Error(`Xvfb ended as it started (${code})`)));
        });
        return new Screen(display, join(folder, "Xvfb_screen0"));
    }

    /** The colour there, as `rrggbb`. */
    at(x: number, y: number): string {
        readSync(this.picture, this.pixel, 0, 4, this.begins + y * this.row + x * 4);
        return [2, 1, 0].map((part) => (this.pixel[part] ?? 0).toString(16).padStart(2, "0")).join("");
    }

    /** When `colour` was there, by `performance.now()`: looked for about every millisecond, which costs next to nothing. */
    async until(colour: string, x: number, y: number, within: number): Promise<number> {
        for (const late = performance.now() + within; ; await pause(1)) {
            if (this.at(x, y) === colour) {
                return performance.now();
            }
            if (performance.now() > late) {
                throw new Error(`the screen has ${this.at(x, y)} where ${colour} was waited for`);
            }
        }
    }
}
