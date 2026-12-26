import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { type FakeSession, type FakeSessionOptions, fakeRecords, fakeSessionApi } from "@intentic/extension-api/session-testing";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { bindHost } from "../host";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { addKey, pressRunner, registerRunner, runnerPressState, watchRunnerPresses } from "./useRunnerFleet";

// A registration takes minutes, longer than a reader stays on Pipelines. Its press is a run of the editor's operations
// ledger, not the Runners section's: these hold that a section remounted mid-registration still sees it running and
// cannot start a second one, and that a refusal landing while no section is mounted reaches the reader as a receipt and
// waits for the next section to show it.

await registerExtensionMessages(extensionIdOf(manifest), messages);

const Z440 = { id: `host-z440`, label: `z440` };

// A machine's answer the test hands out when it chooses, as a registration's comes minutes after the press.
const later = () => {
    const answer = Promise.withResolvers<{ said: string }>();
    return {
        resolve: (said: string): void => answer.resolve({ said }),
        reject: (cause: Error): void => answer.reject(cause),
        call: jest.fn(() => answer.promise),
    };
};

// The Runners section as far as the presses go: open, it watches them; `close` is the reader leaving Pipelines.
const openSection = () => {
    const scope = effectScope();
    scope.run(() => watchRunnerPresses());
    return { close: (): void => scope.stop() };
};

let session: FakeSession;

// A page: its own ledger, over whatever the sandbox keeps (`records`), bound as the extension's host.
const page = (made: FakeSessionOptions = {}): FakeSession => {
    session = fakeSessionApi(made);
    bindHost(unstubbed<IntenticApi>(`host`, session.api));
    return session;
};

beforeEach(() => {
    resetSandboxScope();
    page();
});

test(`a section remounted mid-registration sees it running and cannot press a second one`, async () => {
    const first = later();
    const section = openSection();
    const registering = registerRunner(Z440, `z440-worker-9`, first.call);

    // The reader leaves Pipelines and comes back: the section that pressed is gone, a new one reads the ledger.
    section.close();
    const back = openSection();
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Adding z440-worker-9: this takes a few minutes.` });

    const second = later();
    expect(await registerRunner(Z440, `z440-worker-10`, second.call)).toBe(false);
    expect(second.call).not.toHaveBeenCalled();

    first.resolve(`Registered z440-worker-9.`);
    expect(await registering).toBe(true);
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Registered z440-worker-9.` });
    // Seen where it landed: no receipt, and it goes with the section that drew it.
    expect(session.receipts).toEqual([]);
    back.close();
    expect(runnerPressState().notes).toEqual({});
});

test(`a refusal landing while no section is mounted reaches the reader, waits for the next section, and goes once that one has shown it`, async () => {
    const machine = later();
    const reread = jest.fn(() => Promise.resolve());
    const section = openSection();
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call, reread);
    section.close();

    machine.reject(new Error(`GitHub refused the registration token: admin is needed on acme/shop`));
    expect(await registering).toBe(false);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(session.receipts).toEqual([
        { tone: `problem`, title: `The change to z440-worker-9 on z440 failed`, detail: `GitHub refused the registration token: admin is needed on acme/shop` },
    ]);
    expect(runnerPressState().notes[Z440.id]).toEqual({
        tone: `danger`,
        text: `GitHub refused the registration token: admin is needed on acme/shop`,
    });

    // The next section draws it, and when that one goes too, it has been seen.
    openSection().close();
    expect(runnerPressState().notes).toEqual({});
});

test(`the sentence under a computer is the last one said, not the last press's`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000);
    const section = openSection();
    const machine = later();
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call);
    jest.setSystemTime(2_000);
    await pressRunner(Z440, `z440-worker-1`, `stop`, async () => ({ said: `Stopped z440-worker-1.` }));
    expect(runnerPressState().notes[Z440.id]?.text).toBe(`Stopped z440-worker-1.`);
    expect(runnerPressState().busy).toEqual(new Set([addKey(Z440)]));

    jest.setSystemTime(3_000);
    machine.resolve(`Registered z440-worker-9.`);
    await registering;
    expect(runnerPressState().notes[Z440.id]?.text).toBe(`Registered z440-worker-9.`);
    section.close();
    jest.useRealTimers();
});

test(`an answer landing after a sandbox switch is not said under the other sandbox`, async () => {
    const machine = later();
    const reread = jest.fn(() => Promise.resolve());
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call, reread);
    resetSandboxScope();

    machine.reject(new Error(`refused`));
    expect(await registering).toBe(false);
    expect(runnerPressState()).toEqual({ busy: new Set(), notes: {} });
    expect(reread).not.toHaveBeenCalled();
});

// A registration outlives the page too: the sandbox keeps a record of it, which is what a reloaded page, or another
// computer, reads. The ledger's own rules for a record (a lapsed lease, another's press) are operationRecords.test.ts's.
test(`a registration survives a reload: the page that comes back holds Add, and reads the answer once the machine gives it`, async () => {
    const records = fakeRecords();
    const before = page({ records });
    const machine = later();
    // The page names the record on the registration request; the sandbox serves it to its end, whatever the page does.
    void registerRunner(Z440, `z440-worker-9`, (undertaking) => records.serve(undertaking, machine.call()));

    before.unload();
    page({ records });
    const section = openSection();
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);
    const second = later();
    expect(await registerRunner(Z440, `z440-worker-10`, second.call)).toBe(false);
    expect(second.call).not.toHaveBeenCalled();

    machine.resolve(`Registered z440-worker-9.`);
    await waitFor(() => expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Registered z440-worker-9.` }));
    expect(runnerPressState().busy.size).toBe(0);
    section.close();
});
