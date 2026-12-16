import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { type FakeSession, type FakeSessionOptions, fakeRecords, fakeSessionApi } from "@intentic/extension-api/session-testing";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { unstubbed } from "@intentic/testing";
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

test(`a quick press's answer goes with the section that drew it`, async () => {
    const section = openSection();
    expect(await pressRunner(Z440, `z440-worker-1`, `start`, async () => ({ said: `Started z440-worker-1.` }))).toBe(true);
    expect(runnerPressState().notes[Z440.id]?.text).toBe(`Started z440-worker-1.`);
    section.close();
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

// A registration outlives the page too: the sandbox keeps a record of it, so a reload or another computer, whose ledger
// never heard of the press, reads it from there.
const ADDING = `Adding z440-worker-9: this takes a few minutes.`;

test(`a registration survives a reload: the page that comes back holds Add, and reads "added" once the machine answers`, async () => {
    const records = fakeRecords();
    const before = page({ records });
    const machine = later();
    // The page names the record on the registration request; the sandbox serves it to its end, whatever the page does.
    void registerRunner(Z440, `z440-worker-9`, (undertaking) => records.serve(undertaking, machine.call()));

    // The reload: the page that pressed is gone, and a new one with a ledger of its own never saw the press.
    before.unload();
    page({ records });
    const section = openSection();
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: ADDING });
    const second = later();
    expect(await registerRunner(Z440, `z440-worker-10`, second.call)).toBe(false);
    expect(second.call).not.toHaveBeenCalled();

    // Minutes pass with no word from any page: the request holds the record, so Add stays held.
    records.lapse(`runners/${Z440.id}/add`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);

    // The machine answers the request: the sandbox settles the record with it, and the reloaded page reads it.
    machine.resolve(`Registered z440-worker-9.`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Registered z440-worker-9.` });
    expect(records.at(`runners/${Z440.id}/add`)).toMatchObject({ state: `done`, value: { said: `Registered z440-worker-9.` } });
    expect(machine.call).toHaveBeenCalledTimes(1);
    section.close();
});

test(`a registration refused after a reload reads as the refusal the pressing page would have shown`, async () => {
    const records = fakeRecords();
    const before = page({ records });
    const machine = later();
    void registerRunner(Z440, `z440-worker-9`, (undertaking) => records.serve(undertaking, machine.call())).catch(() => undefined);
    before.unload();
    page({ records });
    const section = openSection();

    machine.reject(new Error(`admin is needed on acme/shop`));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `danger`, text: `admin is needed on acme/shop` });
    expect(records.at(`runners/${Z440.id}/add`)?.failure).toEqual({ title: `The change to z440-worker-9 on z440 failed`, detail: `admin is needed on acme/shop` });
    section.close();
});

test(`where nothing serves the request, a reloaded page frees Add once the press's lease runs out, and reads it as not known`, async () => {
    const records = fakeRecords();
    const before = page({ records });
    const machine = later();
    void registerRunner(Z440, `z440-worker-9`, machine.call);

    before.unload();
    page({ records });
    const section = openSection();
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);

    // The page that pressed is gone and never says how it ended: once its lease runs out the sandbox lets the press go.
    records.lapse(`runners/${Z440.id}/add`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `danger`, text: `No word came from where it was started, so how it ended is not known.` });
    expect(records.at(`runners/${Z440.id}/add`)).toMatchObject({ state: `abandoned` });
    section.close();
});

test(`a second computer cannot register a runner the first is registering, and reads the first one's answer`, async () => {
    const records = fakeRecords();
    const first = page({ records, actor: `ann` });
    const machine = later();
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call);
    const firstHost = first.api;

    const other = page({ records, actor: `bob` });
    const section = openSection();
    const second = later();
    expect(await registerRunner(Z440, `z440-worker-10`, second.call)).toBe(false);
    expect(second.call).not.toHaveBeenCalled();
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: ADDING });

    machine.resolve(`Registered z440-worker-9.`);
    await registering;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(firstHost.operations.at(`runners/${Z440.id}/add`)?.state).toBe(`done`);
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Registered z440-worker-9.` });
    // Another's press ended where it was pressed: the second computer raises no receipt for it.
    expect(other.receipts).toEqual([]);
    section.close();
});
