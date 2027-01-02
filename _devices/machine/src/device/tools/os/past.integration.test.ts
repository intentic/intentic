import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { grantWith, saidBy } from "../../device-testing.js";
import { pastTools, ScreenPast } from "./past.js";

// When the last minutes of the screen are kept and who may read them. What is kept is ic's (_hosts/ic/src/os/past), and how
// it is told is @intentic/desktop-automation's (src/history); the program that keeps them is a fake here.

const home = mkdtempSync(join(tmpdir(), "past-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const seen = grantWith(["screen"]);

const settle = async (what: () => boolean): Promise<void> => await waitFor(() => expect(what()).toBe(true), { timeout: 5_000, interval: 5 });

// A machine whose image says nothing of it, or `image`, and whose owner says nothing yet.
const machine = (name: string, { image, why }: { readonly image?: boolean; readonly why?: () => string | undefined } = {}) => {
    const [defaults, owners] = [join(home, `${name}-image.json`), join(home, `${name}-owner.json`)];
    writeFileSync(defaults, JSON.stringify(image === undefined ? { updates: "stage" } : { screenHistory: image }));
    const programs: { closed: boolean }[] = [];
    const logged: string[] = [];
    const past = new ScreenPast({
        settings: [defaults, owners],
        everyMs: 20,
        open: () => {
            const program = { closed: false };
            programs.push(program);
            return {
                unavailable: async () => why?.(),
                close: () => {
                    program.closed = true;
                },
                past: async () => ({ since: 120_000, size: 0, screens: [{ called: "eDP-1", x: 0, y: 0, width: 1920, height: 1080 }], moments: [], gaps: [] }),
                picture: async () => ({ width: 1, height: 1, data: new Uint8Array(3) }),
            };
        },
    });
    const [tool] = pastTools(defaults, past);
    return {
        past,
        programs,
        logged,
        log: (line: string) => void logged.push(line),
        // Replaced in one step, as ic writes it.
        owner: (on: boolean) => {
            writeFileSync(`${owners}.new`, JSON.stringify({ isolation: "auto", screenHistory: on }));
            renameSync(`${owners}.new`, owners);
        },
        read: async (scopes = seen) => saidBy((await tool?.call({}, scopes)) ?? {}),
    };
};

test("nothing is kept until the owner turns it on, and from then on only until it is turned off", async () => {
    const { past, programs, owner, read, log, logged } = machine("switch");
    const round = past.start(log);
    await expect(read()).rejects.toThrow(/Nothing is kept of this device's screen.*System settings, Lock and privacy/);
    expect(programs).toEqual([]);

    owner(true);
    await settle(() => programs.length === 1);
    expect(await read()).toContain("What was on");
    expect(programs).toEqual([{ closed: false }]);

    owner(false);
    await settle(() => programs[0]?.closed === true);
    await expect(read()).rejects.toThrow(/Nothing is kept/);
    expect(programs).toHaveLength(1);
    expect(logged).toEqual(["keeping the last five minutes of the screen"]);
    round.stop();
});

test("only a sandbox that may see the screen reads it, whatever else it may do", async () => {
    const { owner, programs, read } = machine("scope");
    owner(true);
    await expect(read(grantWith(["shell", "write", "control", "sandboxes", "destructive"]))).rejects.toThrow(/"See the screen" is switched off/);
    expect(programs).toEqual([]);
    expect(await read()).toContain("What was on");
});

test("the owner's word wins over the image's", async () => {
    const { owner, read, programs } = machine("image", { image: true });
    expect(await read()).toContain("What was on");
    owner(false);
    await expect(read()).rejects.toThrow(/Nothing is kept/);
    expect(programs).toEqual([{ closed: true }]);
});

test("a screen that cannot be kept is said once in the log, tried again, and told to who asks", async () => {
    let why: string | undefined = "sway is gone.";
    const { past, owner, read, log, logged } = machine("gone", { why: () => why });
    owner(true);
    const round = past.start(log);
    await settle(() => logged.length === 1);
    await expect(read()).rejects.toThrow(/cannot be read: sway is gone\./);
    why = undefined;
    await settle(() => logged.length === 2);
    expect(logged).toEqual(["the last five minutes of the screen are not kept: sway is gone.", "keeping the last five minutes of the screen"]);
    round.stop();
});

test("the agent stopping ends it", async () => {
    const { past, owner, programs, log } = machine("stop");
    owner(true);
    const round = past.start(log);
    await settle(() => programs.length === 1);
    round.stop();
    expect(programs).toEqual([{ closed: true }]);
});

test("it is offered on Intentic OS alone", () => {
    expect(pastTools(join(home, "no-release.json"))).toEqual([]);
});
