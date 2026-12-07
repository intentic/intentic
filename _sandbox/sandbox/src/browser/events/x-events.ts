import { Socket } from "node:net";
import { createInterface } from "node:readline";
import { spawnAs } from "../../workload/workload-class.js";

/* What an X display says as it happens, heard through `xev` (x11-utils, beside the xprop and xwininfo the desktop
   already reads): a window moved or resized (ConfigureNotify, the synthetic one a window manager sends on a move
   included), mapped, unmapped or destroyed, a property set (PropertyNotify, with its name), the screen resized by RandR.
   One sleeping process per watch, for as long as somebody needs the answer, instead of asking the display on a clock.
   xev selects only notify events, which any number of clients may select beside a window manager. */

const XEV = "/usr/bin/xev";

// xev's `-event` masks this daemon asks for.
export type XEventMask = "structure" | "substructure" | "property" | "randr";

export interface XEvent {
    // The event's name as X spells it: "ConfigureNotify", "PropertyNotify", "DestroyNotify".
    readonly kind: string;
    // The property a PropertyNotify is about ("WM_NAME"); undefined for any other event.
    readonly atom?: string | undefined;
}

/**
 * Reads xev's output a line at a time, calling `heard` once per event: at its first line ("ConfigureNotify event,
 * serial 18, …"), or for a PropertyNotify at the line naming its atom ("    atom 0x27 (WM_NAME), …").
 */
export const xevReader = (heard: (event: XEvent) => void): ((line: string) => void) => {
    let property = false;
    return (line) => {
        const head = /^(\w+) event, serial/u.exec(line);
        if (head?.[1] !== undefined) {
            property = head[1] === "PropertyNotify";
            if (!property) {
                heard({ kind: head[1] });
            }
            return;
        }
        const atom = property ? /^\s+atom 0x[0-9a-f]+ \(([^)]*)\)/iu.exec(line) : null;
        if (atom?.[1] !== undefined) {
            property = false;
            heard({ kind: "PropertyNotify", atom: atom[1] });
        }
    };
};

export const xevArgs = (target: "root" | string, masks: readonly XEventMask[]): string[] => [
    ...(target === "root" ? ["-root"] : ["-id", target]),
    ...masks.flatMap((mask) => ["-event", mask]),
];

// Set once a start of xev found no program to run: later watches answer undefined at once rather than try again.
let xevMissing = false;

/**
 * Hears the events `masks` select on `target` (the root window, or a window by its id) of `display` until the returned
 * stop is called; `ended` once xev ends by itself (the window or the display gone), or could not start. Undefined once
 * xev has been found missing, which leaves the caller with what it read last.
 */
export const watchXEvents = (
    display: string,
    target: "root" | string,
    masks: readonly XEventMask[],
    heard: (event: XEvent) => void,
    ended?: () => void,
): (() => void) | undefined => {
    if (xevMissing) {
        return undefined;
    }
    // A watcher the daemon holds for as long as someone needs it, ranked as a service.
    const child = spawnAs({ class: "service" }, XEV, xevArgs(target, masks), { env: { ...process.env, DISPLAY: display }, stdio: ["ignore", "pipe", "ignore"] });
    let over = false;
    const end = (): void => {
        if (!over) {
            over = true;
            ended?.();
        }
    };
    const output = child.stdout;
    if (output !== null) {
        createInterface({ input: output }).on(
            "line",
            xevReader((event) => {
                if (!over) {
                    heard(event);
                }
            }),
        );
    }
    // No program to run (an image without x11-utils) is learned here, from the start that failed, not by a look at the
    // disk first; any other failure ends the watch like an exit.
    child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
            xevMissing = true;
        }
        end();
    });
    child.on("exit", end);
    // A watch never keeps the daemon, or a test that started one, alive.
    child.unref();
    if (output instanceof Socket) {
        output.unref();
    }
    return () => {
        if (!over) {
            over = true;
            child.kill();
        }
    };
};
