import { createConnection } from "node:net";
import { errorMessage } from "@intentic/base/errors";
import { parseSwayCommandAnswers, parseSwayLayout, parseSwayTree, type SwayLayout } from "../parse.js";
import { environment } from "../run.js";
import { DesktopError, type Point, type Rect, type WindowInfo } from "../types.js";

/* SWAY'S OWN SOCKET (2026-12-31), spoken here rather than through `swaymsg`: a click was seven programs started one after
   another, and is one round trip of well under a millisecond. The protocol is i3's: `i3-ipc`, the payload's length and
   the message's kind as 32-bit numbers in the machine's own order, then the payload; an answer has the same shape. */

const MAGIC = Buffer.from("i3-ipc");
const HEADER_BYTES = MAGIC.length + 8;
const RUN_COMMAND = 0;
const GET_OUTPUTS = 3;
const GET_TREE = 4;
const ANSWERS_WITHIN_MS = 5_000;

const socketPath = (): string | undefined => [environment()["SWAYSOCK"], environment()["I3SOCK"]].find((path) => path !== undefined && path !== "");

/** Whether this desktop is sway, whose socket lists its windows and screens and moves its pointer. */
export const swayRunning = (): boolean => socketPath() !== undefined;

const framed = (kind: number, payload: string): Buffer => {
    const body = Buffer.from(payload);
    const header = Buffer.alloc(HEADER_BYTES);
    MAGIC.copy(header);
    // Every machine sway runs on here is little-endian.
    header.writeUInt32LE(body.length, MAGIC.length);
    header.writeUInt32LE(kind, MAGIC.length + 4);
    return Buffer.concat([header, body]);
};

// The payload of the answer in `heard`, once all of it is there.
const answerIn = (heard: Buffer): string | undefined => {
    if (heard.length < HEADER_BYTES) {
        return undefined;
    }
    if (!heard.subarray(0, MAGIC.length).equals(MAGIC)) {
        throw new DesktopError("Sway's socket answered something that is not its protocol.");
    }
    const end = HEADER_BYTES + heard.readUInt32LE(MAGIC.length);
    return heard.length < end ? undefined : heard.toString("utf8", HEADER_BYTES, end);
};

const ask = (kind: number, payload = ""): Promise<string> =>
    new Promise((resolve, reject) => {
        const path = socketPath();
        if (path === undefined) {
            reject(new DesktopError("This desktop is not sway: neither SWAYSOCK nor I3SOCK names its socket."));
            return;
        }
        const socket = createConnection(path);
        const chunks: Buffer[] = [];
        const fail = (why: string): void => {
            socket.destroy();
            reject(new DesktopError(`Sway did not answer at ${path}: ${why}`));
        };
        socket.setTimeout(ANSWERS_WITHIN_MS, () => fail(`nothing within ${ANSWERS_WITHIN_MS / 1_000}s`));
        socket.on("error", (error) => fail(errorMessage(error)));
        socket.on("close", () => fail("it hung up"));
        socket.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
            try {
                const answer = answerIn(Buffer.concat(chunks));
                if (answer !== undefined) {
                    resolve(answer);
                    socket.destroy();
                }
            } catch (error) {
                fail(errorMessage(error));
            }
        });
        socket.write(framed(kind, payload));
    });

/** Runs `commands` in one round trip, in order. Sway reads each as a command line of its own, where `;` starts another and
    `exec` runs a program, so nothing of a caller's own text may go in here. */
export const swayCommands = async (...commands: readonly string[]): Promise<void> => {
    const refused = parseSwayCommandAnswers(await ask(RUN_COMMAND, commands.join("; ")));
    if (refused !== undefined) {
        throw new DesktopError(`Sway refused "${commands.join("; ")}": ${refused}`);
    }
};

export const swayLayout = async (): Promise<SwayLayout> => {
    const layout = parseSwayLayout(await ask(GET_OUTPUTS));
    if (layout.displays.length === 0) {
        throw new DesktopError("Sway lists no screen that is on.");
    }
    return layout;
};

/** A rectangle of sway's layout, which counts in units a scaled screen draws several pixels for, as pixels of the picture. */
const inPicture = ({ origin, scale }: SwayLayout, rect: Rect): Rect => {
    const x = Math.round((rect.x - origin.x) * scale);
    const y = Math.round((rect.y - origin.y) * scale);
    return { x, y, width: Math.round((rect.x + rect.width - origin.x) * scale) - x, height: Math.round((rect.y + rect.height - origin.y) * scale) - y };
};

/** The command that puts the pointer on a pixel of the picture. Sway counts `cursor set` from the layout's own corner,
    whatever that corner's coordinates are (measured with a screen left of 0,0, 2026-12-31). */
export const cursorTo = ({ scale }: SwayLayout, to: Point): string => `seat - cursor set ${(to.x / scale).toFixed(2)} ${(to.y / scale).toFixed(2)}`;

export const swayWindows = async (): Promise<WindowInfo[]> => {
    const [layout, tree] = await Promise.all([swayLayout(), ask(GET_TREE)]);
    return parseSwayTree(tree).map((window) => ({ ...window, bounds: inPicture(layout, window.bounds) }));
};
