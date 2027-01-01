import { type Box, type Found, gapsIn } from "@intentic/testing/sandbox-box";
import { AN_EXTENSION, atRest, faultCase, type FaultCase, readyBox, seconds, sleep, wentOn } from "../case.js";

// One faulty extension beside the image's own. It is the owner's: written into the workspace and approved, as an agent's or
// a hand-made one is.

const ID = "faults.faulty";
const FOLDER = "/work/.intentic/config/workspace-extensions/faulty";
const MANIFEST = {
    publisher: "faults",
    name: "faulty",
    title: "Faulty",
    description: "Breaks on purpose",
    version: "1.0.0",
    icon: "bug",
    engines: { intentic: "^2.33.0" },
    server: "server.js",
};

const WATCH_MS = 45_000;
// Approving one is a restart of every backend today, and moving a faulty one out may be another: a few seconds, once.
const OUTAGE_MOST_MS = 8_000;
const SETTLED_MS = 10_000;

interface Why {
    readonly why?: string;
}

interface Listed {
    readonly id: string;
    readonly digest?: string;
    readonly backend?: {
        readonly state: string;
        readonly detail?: string;
        /** Given a thread or a process of its own, switched off after failing there too, or running on after an error of its. */
        readonly movedOut?: Why;
        readonly switchedOff?: Why;
        readonly uncaught?: { readonly message?: string };
    };
}

const waiting = async (box: Box): Promise<string> => {
    for (let tries = 0; tries < 80; tries += 1) {
        const { pending = [] } = await box.hand.json<{ pending?: readonly Listed[] }>({ path: "/extensions" });
        const digest = pending.find(({ id }) => id === ID)?.digest;
        if (digest !== undefined) {
            return digest;
        }
        await sleep(250);
    }
    throw new Error("the faulty extension never came up for approval");
};

const others = (box: Box): Promise<Found> =>
    box.hand.watched("other").then((samples) => {
        const { down, longestMs, settled } = gapsIn(samples, ({ status }) => status === 404, SETTLED_MS);
        return {
            held: settled && longestMs <= OUTAGE_MOST_MS,
            saw: `down in ${String(Math.round(down * 100))}% of ${String(samples.length)} asks over ${seconds(WATCH_MS)}, ${seconds(longestMs)} at the longest${settled ? "" : ", and not over"}`,
            figures: { downPercent: Math.round(down * 100), longestOutageMs: longestMs },
        };
    });

const named = async (box: Box): Promise<Found> => {
    const { extensions } = await box.hand.json<{ extensions: readonly Listed[] }>({ path: "/extensions" });
    const backend = extensions.find(({ id }) => id === ID)?.backend;
    const detail = backend?.state === "error" ? backend.detail : undefined;
    // The process they share says how it ended on every row, for the moment it is down: that names no extension.
    const shared = detail !== undefined && extensions.some((other) => other.id !== ID && other.backend?.detail === detail);
    const why = backend?.switchedOff?.why ?? backend?.movedOut?.why ?? backend?.uncaught?.message ?? (shared ? undefined : detail);
    const said = why ?? detail;
    return {
        held: why !== undefined && why !== "",
        saw: `its row says ${backend === undefined ? "nothing" : `${backend.state}${said === undefined ? "" : `: ${said.slice(0, 120)}`}`}${why === undefined && shared ? ", as every other's does" : ""}`,
    };
};

const faulty = (name: string, breaks: string, server: string): FaultCase =>
    faultCase({
        name,
        breaks,
        checks: {
            others: {
                expect: "the other extensions stay up",
                today: "fails",
                because: "every backend runs in one process, activated one after another with no time limit, and nothing takes the faulty one out",
                holdsWith: ["extension-threads"],
            },
            named: {
                expect: "the faulty extension's row says what is wrong with it",
                today: "fails",
                because: "the host dies or hangs whole, so no fault is traced to an extension",
                holdsWith: ["extension-threads"],
            },
            daemon: { expect: "the daemon answers throughout", today: "holds" },
        },
        run: async (bench) => {
            const box = await readyBox(bench, name);
            await atRest(box);
            await box.hand.write(`${FOLDER}/intentic-extension.json`, JSON.stringify(MANIFEST));
            await box.hand.write(`${FOLDER}/server.js`, server);
            const digest = await waiting(box);
            await box.hand.watch("other", { path: AN_EXTENSION, timeoutMs: 2_000 });
            await box.hand.watch("health", { path: "/health", timeoutMs: 2_000 });
            await box.hand.json({ method: "POST", path: `/extensions/${ID}/approve`, body: { digest } });
            await sleep(WATCH_MS);
            return {
                others: await others(box),
                named: await named(box),
                daemon: wentOn(await box.hand.watched("health")),
            };
        },
    });

export const EXTENSION_CASES: readonly FaultCase[] = [
    faulty(
        "extension-rejection",
        "one extension throws a stray promise rejection 4 s after every start",
        `export const activateServer = () => { setTimeout(() => { Promise.reject(new Error("faulty: a stray rejection")); }, 4000); };\n`,
    ),
    faulty("extension-hangs", "one extension's activation never returns", `export const activateServer = () => new Promise(() => {});\n`),
    faulty(
        "extension-loops",
        "one extension loops forever 4 s after its start",
        `export const activateServer = () => { setTimeout(() => { for (;;) {} }, 4000); };\n`,
    ),
];
