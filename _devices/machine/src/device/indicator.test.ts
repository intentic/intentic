import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import { type Caller, createIndicator, IDLE_MS, PAUSE_HOTKEY, type PersonOnScreen } from "./indicator.js";
import { ScopeError } from "./policy.js";
import { fakeIndicatorDeps } from "./device-testing.js";

/* The notice's state machine against a fake helper and a fake clock: when it opens, what it says, when it goes, and the
   pause the person at the machine holds. The helper's window itself is desktop-automation's, and a person's to judge. */

const said: string[] = [];
const link = (host: string): Caller => ({ sandboxUrl: `https://${host}`, log: (message) => void said.push(message) });
const ALPHA = link("alpha.example.dev");
const BETA = link("beta.example.dev");

const DRIVING = `Intentic agent is controlling this computer · alpha.example.dev · ${PAUSE_HOTKEY} pauses`;
const PAUSED = `Intentic agent paused · alpha.example.dev · ${PAUSE_HOTKEY} resumes`;

beforeEach(() => {
    jest.useFakeTimers();
    said.length = 0;
});
afterEach(() => jest.useRealTimers());

test("an action restarts the countdown, and IDLE_MS after the last one the helper is closed, not just hidden", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    await indicator.control(ALPHA);
    await advanceTimersByTimeAsync(IDLE_MS - 1_000);
    await indicator.control(ALPHA);
    await advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([false]);
    await advanceTimersByTimeAsync(1);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([true]);

    // The next session gets a helper of its own.
    await indicator.control(ALPHA);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([true, false]);
    expect(fake.helpers[1]?.shown).toEqual([DRIVING]);
});

test("a link that disconnects takes the notice down at once; one still driving keeps it up under its own name", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    await indicator.control(ALPHA);
    await indicator.control(BETA);
    expect(fake.helpers[0]?.shown.at(-1)).toBe(`Intentic agent is controlling this computer · beta.example.dev · ${PAUSE_HOTKEY} pauses`);

    // A link that never drove anything leaving changes nothing.
    indicator.release("https://gamma.example.dev");
    indicator.release(BETA.sandboxUrl);
    expect(fake.helpers[0]?.closed).toBe(false);
    expect(fake.helpers[0]?.shown.at(-1)).toBe(DRIVING);

    indicator.release(ALPHA.sandboxUrl);
    expect(fake.helpers[0]?.closed).toBe(true);

    // The countdowns went with the links: a new session is not cut short by the old one's.
    await indicator.control(ALPHA);
    await advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([true, false]);
});

test("the hotkey pauses every action, in the person's words, on the notice, on disk and in the audit log; again resumes", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    await indicator.control(ALPHA);

    fake.helpers[0]?.events.hotkey();
    expect(fake.helpers[0]?.shown.at(-1)).toBe(PAUSED);
    await expect(indicator.control(ALPHA)).rejects.toThrow(ScopeError);
    await waitFor(() => expect(fake.saved()).toBe(true));

    fake.helpers[0]?.events.hotkey();
    await expect(indicator.control(ALPHA)).resolves.toBeUndefined();
    expect(fake.helpers[0]?.shown.at(-1)).toBe(DRIVING);
    await waitFor(() => expect(fake.saved()).toBe(false));
    expect(fake.audited).toEqual([
        { tool: "local-pause", ok: true, detail: `paused by the person at this computer (${PAUSE_HOTKEY})` },
        { tool: "local-pause", ok: true, detail: `resumed by the person at this computer (${PAUSE_HOTKEY})` },
    ]);
    // One helper throughout: pausing is a change of words, not of window.
    expect(fake.helpers).toHaveLength(1);
});

// A sandbox can restart this agent; a pause that a restart lifted would be one the agent could lift.
test("a pause read back at start refuses from the first action, outlives the notice, and is lifted by the hotkey alone", async () => {
    const fake = fakeIndicatorDeps({ paused: true });
    const indicator = createIndicator(fake.deps);
    await expect(indicator.control(ALPHA)).rejects.toThrow(ScopeError);
    expect(fake.helpers[0]?.shown).toEqual([PAUSED]);
    await advanceTimersByTimeAsync(IDLE_MS);
    expect(fake.helpers[0]?.closed).toBe(true);
    await expect(indicator.control(ALPHA)).rejects.toThrow(ScopeError);
    expect(fake.helpers[1]?.shown).toEqual([PAUSED]);

    fake.helpers[1]?.events.hotkey();
    await expect(indicator.control(ALPHA)).resolves.toBeUndefined();
});

test("a helper that dies by itself is not respawned while the links keep acting; the next session tries again", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    await indicator.control(ALPHA);
    fake.helpers[0]?.events.exited("Windows would not keep the notice out of screen captures (error 5).");
    await indicator.control(ALPHA);
    expect(fake.helpers).toHaveLength(1);
    expect(said).toEqual(["the on-screen notice stopped: Windows would not keep the notice out of screen captures (error 5)."]);

    await advanceTimersByTimeAsync(IDLE_MS);
    await indicator.control(ALPHA);
    expect(fake.helpers).toHaveLength(2);
    expect(fake.helpers[1]?.shown).toEqual([DRIVING]);
});

test("a helper that cannot start costs the notice, never the action", async () => {
    const fake = fakeIndicatorDeps();
    let attempts = 0;
    const indicator = createIndicator({
        ...fake.deps,
        open: () => {
            attempts += 1;
            throw new Error("spawn EINVAL");
        },
    });
    await expect(indicator.control(ALPHA)).resolves.toBeUndefined();
    await expect(indicator.control(ALPHA)).resolves.toBeUndefined();
    expect(attempts).toBe(1);
    expect(said).toEqual(["the on-screen notice could not open: spawn EINVAL"]);
});

test("keys another program holds are not advertised on the notice", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    await indicator.control(ALPHA);
    fake.helpers[0]?.events.hotkeyTaken();
    expect(fake.helpers[0]?.shown.at(-1)).toBe("Intentic agent is controlling this computer · alpha.example.dev");
});

// --- people and sandboxes connected through intentic-remoted (remote/remote.ts) ---------------------------------------

const person = (kind: PersonOnScreen["kind"], host = "beta.example.dev"): PersonOnScreen => ({ kind, sandboxUrl: `https://${host}` });
const uses = (label: string, host = "alpha.example.dev") => ({ sandboxUrl: `https://${host}`, label });
const log = (message: string): void => void said.push(message);

test("people connected keep the notice up under their sandbox, by the foremost of what they do and after an agent driving", async () => {
    const fake = fakeIndicatorDeps();
    const indicator = createIndicator(fake.deps);
    const last = (): string | undefined => fake.helpers[0]?.shown.at(-1);
    await indicator.people([person("terminal")], log);
    expect(last()).toBe(`A person is in a terminal on this computer · beta.example.dev · ${PAUSE_HOTKEY} pauses`);
    await indicator.people([person("terminal"), person("view"), person("view")], log);
    expect(last()).toBe(`People are viewing this computer · beta.example.dev · ${PAUSE_HOTKEY} pauses`);

    await indicator.control(ALPHA);
    expect(last()).toBe(`Intentic agent is controlling this computer · People are viewing this computer · alpha.example.dev · ${PAUSE_HOTKEY} pauses`);
    await advanceTimersByTimeAsync(IDLE_MS);
    await indicator.people([person("control"), person("view")], log);
    expect(last()).toBe(`A person is using the mouse and keyboard · beta.example.dev · ${PAUSE_HOTKEY} pauses`);

    await indicator.people([], log);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([true]);
});

test("sandboxes listening and watching keep it up, each named with all it uses, and a pause saved earlier covers them from the first line", async () => {
    const fake = fakeIndicatorDeps({ paused: true });
    const indicator = createIndicator(fake.deps);
    const last = (): string | undefined => fake.helpers[0]?.shown.at(-1);
    await indicator.listening([uses("Speakers"), uses("Zoom", "beta.example.dev"), uses("Microphone"), uses("Speakers")], log);
    expect(fake.helpers[0]?.shown).toEqual([
        `alpha.example.dev is listening to Speakers and Microphone · beta.example.dev is listening to Zoom (paused) · ${PAUSE_HOTKEY} resumes`,
    ]);
    fake.helpers[0]?.events.hotkey();
    await indicator.watching([uses("ASUS FHD webcam")], log);
    await indicator.listening([], log);
    expect(last()).toBe(`alpha.example.dev is watching ASUS FHD webcam · ${PAUSE_HOTKEY} pauses`);

    await indicator.watching([], log);
    expect(fake.helpers.map((helper) => helper.closed)).toEqual([true]);
});
