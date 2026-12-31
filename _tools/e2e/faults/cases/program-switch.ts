import { type Box, type Found, NEXT_MAIN, NEXT_PROGRAM, PROGRAMS, switchScript } from "@intentic/testing/sandbox-box";
import { type Bench, type FaultCase, faultCase, ownersServer, readyBox, seconds, sleep } from "../case.js";

// A release's program put beside the running one, as `ic` puts it there (_hosts/ic/src/sandbox/switching/place.blood), and netd
// asked to switch to it (_sandbox/netd/crates/netd/src/switching.blood). `ic` itself has a drill of its own
// (_tools/scripts/image/verify-program-switch.sh); here a bad program is what is broken.

const TOLD_WITHIN_MS = 5_000;

const THROWS = `echo 'throw new Error("this program does not start")' > ${NEXT_MAIN}`;
const CRASHES_LATER = `{ echo 'process.env.INTENTIC_FAULT = "crash-after-ready";'; cat /opt/sandbox/dist/main.js; } > ${NEXT_MAIN}`;
// The step that takes loose credentials in never ends, which keeps the agents and the settings closed. Its time is cut to
// seconds: netd's own minute on top of it is what is judged. A bundle these find nothing in is no fault, and says so.
const NEVER_OPENS = `sed -e 's/^\\(.*run: \\)vaultLooseSecrets$/\\1() => new Promise(() => {})/' -e 's/smallFiles: 3 [*] /smallFiles: 0.1 * /' /opt/sandbox/dist/main.js > ${NEXT_MAIN}
[ "$(diff /opt/sandbox/dist/main.js ${NEXT_MAIN} | grep -c '^>')" = 2 ]`;
const RUNS = "";

interface Switch {
    readonly state: string;
    readonly running: string;
    readonly why?: string;
}

const switchOf = async (box: Box): Promise<Switch | undefined> => {
    const said = await box.exec(`cat ${PROGRAMS}/switch.json 2>/dev/null || true`);
    return said.trim() === "" ? undefined : (JSON.parse(said) as Switch);
};

/** Waits for the switch to come to one of `states`; undefined when netd took nothing up, which an image without the part does. */
const until = async (box: Box, states: readonly string[], withinMs: number): Promise<Switch | undefined> => {
    const from = Date.now();
    for (;;) {
        const found = await switchOf(box);
        if (found !== undefined && states.includes(found.state)) {
            return found;
        }
        if ((found === undefined && Date.now() - from > 60_000) || Date.now() - from > withinMs) {
            return undefined;
        }
        await sleep(500);
    }
};

const NOT_TAKEN: Found = { held: false, saw: "nothing took the new program up" };
const PORT = 4_173;

/** What the owner has running: its server's process, which a new container would have ended. */
const serverPid = async (box: Box): Promise<string> => (await box.exec("pgrep -f /faults/server.cjs | head -1 || true")).trim();

const switching = async (
    bench: Bench,
    name: string,
    main: string,
    states: readonly string[],
    withinMs: number,
): Promise<{ readonly box: Box; readonly found: Switch | undefined; readonly server: Found }> => {
    const box = await readyBox(bench, name);
    await ownersServer(box, PORT);
    const before = await serverPid(box);
    // Said once the daemon is ready, a moment after `/health` says so.
    await sleep(TOLD_WITHIN_MS);
    await box.exec(switchScript(main));
    const found = await until(box, states, withinMs);
    const after = await serverPid(box);
    return { box, found, server: { held: before !== "" && before === after, saw: after === "" ? "it ended" : "it kept running" } };
};

const BECAUSE = "every release makes a new container, so no program is ever put beside the running one";
const goesOn = { expect: "a web server in the owner's terminal goes on running through it", today: "holds" } as const;

const backOn = async (box: Box, found: Switch | undefined): Promise<Found> => {
    if (found === undefined) {
        return NOT_TAKEN;
    }
    await box.untilReady();
    const { args } = await box.daemon();
    return { held: found.running === "image" && !args.includes(PROGRAMS), saw: `${found.running} runs: ${found.why ?? "no reason given"}` };
};

const goesBack = (name: string, breaks: string, main: string, withinMs: number): FaultCase =>
    faultCase({
        name,
        breaks,
        checks: {
            back: {
                expect: "the program before it runs again, by itself, and is ready",
                today: "fails",
                because: BECAUSE,
                holdsWith: ["switch-in-place"],
            },
            server: goesOn,
        },
        run: async (bench) => {
            const { box, found, server } = await switching(bench, name, main, ["back"], withinMs);
            return { back: await backOn(box, found), server };
        },
    });

export const PROGRAM_SWITCH_CASES: readonly FaultCase[] = [
    goesBack("program-does-not-start", "a release's program is switched to and does not start", THROWS, 240_000),
    goesBack("program-never-opens", "a release's program is switched to, starts, and one of its areas never opens", NEVER_OPENS, 300_000),
    goesBack("program-crashes-later", "a release's program is switched to, opens, and crashes again and again", CRASHES_LATER, 420_000),
    faultCase({
        name: "program-restarted",
        breaks: "a release's program is switched to, and the container is restarted",
        checks: {
            switched: { expect: "the new program runs", today: "fails", because: BECAUSE, holdsWith: ["switch-in-place"] },
            stays: {
                expect: "the restarted container runs the same program, never the image's older one",
                today: "fails",
                because: BECAUSE,
                holdsWith: ["switch-in-place"],
            },
            server: goesOn,
        },
        run: async (bench) => {
            const began = Date.now();
            const { box, found, server } = await switching(bench, "program-restarted", RUNS, ["opened", "kept", "back"], 240_000);
            if (found === undefined) {
                return { switched: NOT_TAKEN, stays: NOT_TAKEN, server };
            }
            const tookMs = Date.now() - began;
            await box.restart();
            await box.untilReady();
            const { args } = await box.daemon();
            return {
                switched: { held: found.running === "next", saw: `${found.running} runs, ${seconds(tookMs)} after the box began` },
                stays: { held: args.includes(`${NEXT_PROGRAM}/`), saw: args.includes(PROGRAMS) ? "the new one runs" : "the image's runs" },
                server,
            };
        },
    }),
];
