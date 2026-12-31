import type { BootProgress } from "@intentic/sandbox-contract/events/system-events";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { setDaemonBoot } from "../useDaemonBoot";
import { aimedFromHere, awayAt, whenAnswering } from "./sandboxAway";

// Whether the sandbox a press is for is known not to answer, and how a press waits for it.

// Whether `waiting` is over by now, its own callbacks run.
const over = async (waiting: Promise<void>): Promise<boolean> => {
    let done = false;
    void waiting.then(() => (done = true));
    await new Promise((settle) => setTimeout(settle, 0));
    return done;
};

afterEach(() => {
    sandboxIs(`idle`);
    setDaemonBoot(undefined);
    activeSandboxId.value = undefined;
});

// Up, its data routes not served yet.
const BOOTING: BootProgress = { ready: false, startedAt: 0, steps: [] };
const FILES_FIRST: BootProgress = { ...BOOTING, areas: { files: `open`, agents: `opening` } };
const TALKING: BootProgress = { ...BOOTING, areas: { files: `open`, agents: `open`, extensions: `opening` } };

it.each<[string, Parameters<typeof sandboxIs>[0], BootProgress | undefined, boolean]>([
    // Not dialled yet: nothing is known, and a press asks the sandbox as it always did.
    [`never dialled`, `idle`, undefined, false],
    [`answering`, `online`, undefined, false],
    [`dialled and silent`, `away`, undefined, true],
    [`live and still booting`, `online`, BOOTING, true],
    [`whose files are open ahead of its conversations`, `online`, FILES_FIRST, true],
    [`whose conversations are open ahead of its extensions`, `online`, TALKING, false],
])(`a sandbox %s`, (_case, standing, boot, away) => {
    sandboxIs(standing);
    setDaemonBoot(boot);
    expect(awayAt(undefined)).toBe(away);
    // Another sandbox's chat is not this connection's to speak for.
    expect(awayAt(`s2`)).toBe(false);
});

it(`waits for the sandbox to answer, and not at all where it does`, async () => {
    sandboxIs(`online`);
    expect(await over(whenAnswering(() => undefined))).toBe(true);

    sandboxIs(`away`);
    const waiting = whenAnswering(() => undefined);
    expect(await over(waiting)).toBe(false);
    sandboxIs(`online`);
    expect(await over(waiting)).toBe(true);
});

it(`keeps what waits aimed at the sandbox it was pressed on when the browser moves to another`, async () => {
    activeSandboxId.value = `s1`;
    sandboxIs(`away`);
    const box = aimedFromHere(undefined);
    const waiting = whenAnswering(box);
    expect(box()).toBeUndefined();

    activeSandboxId.value = `s2`;
    expect(box()).toBe(`s1`);
    // No longer the one watched, so it is asked and answers for itself.
    expect(await over(waiting)).toBe(true);
    expect(aimedFromHere(`s3`)()).toBe(`s3`);
});
