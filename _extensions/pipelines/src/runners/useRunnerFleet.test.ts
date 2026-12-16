import { resetSandboxScope } from "@intentic/extension-api";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { addKey, leaveRunnerNotes, pressRunner, registerRunner, runnerPressState } from "./useRunnerFleet";

// A registration takes minutes, longer than a reader stays on Pipelines. Its state is the module's, not the Runners
// section's: these hold that a section remounted mid-registration still sees it running and cannot start a second one,
// and that a refusal landing while no section is mounted waits for the next one to show it.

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

beforeEach(() => resetSandboxScope());

test(`a section remounted mid-registration sees it running and cannot press a second one`, async () => {
    const first = later();
    const registering = registerRunner(Z440, `z440-worker-9`, first.call);

    // The reader leaves Pipelines and comes back: the section that pressed is gone, a new one reads the module.
    leaveRunnerNotes();
    expect(runnerPressState().busy.has(addKey(Z440))).toBe(true);
    expect(runnerPressState().notes[Z440.id]?.tone).toBe(`info`);

    const second = later();
    expect(await registerRunner(Z440, `z440-worker-10`, second.call)).toBe(false);
    expect(second.call).not.toHaveBeenCalled();

    first.resolve(`Registered z440-worker-9.`);
    expect(await registering).toBe(true);
    expect(runnerPressState().busy.size).toBe(0);
    expect(runnerPressState().notes[Z440.id]).toEqual({ tone: `info`, text: `Registered z440-worker-9.` });
});

test(`a refusal landing while no section is mounted waits for the next one, and goes once that one has shown it`, async () => {
    const machine = later();
    const reread = jest.fn();
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call, reread);
    leaveRunnerNotes();

    machine.reject(new Error(`GitHub refused the registration token: admin is needed on acme/shop`));
    expect(await registering).toBe(false);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(runnerPressState().notes[Z440.id]).toEqual({
        tone: `danger`,
        text: `GitHub refused the registration token: admin is needed on acme/shop`,
    });

    // The next section draws it, and when that one goes too, it has been seen.
    leaveRunnerNotes();
    expect(runnerPressState().notes).toEqual({});
});

test(`a quick press's answer goes with the section that drew it`, async () => {
    expect(await pressRunner(Z440, `${Z440.id}\nz440-worker-1\nstart`, async () => ({ said: `Started z440-worker-1.` }))).toBe(true);
    expect(runnerPressState().notes[Z440.id]?.text).toBe(`Started z440-worker-1.`);
    leaveRunnerNotes();
    expect(runnerPressState().notes).toEqual({});
});

test(`an answer landing after a sandbox switch is not said under the other sandbox`, async () => {
    const machine = later();
    const reread = jest.fn();
    const registering = registerRunner(Z440, `z440-worker-9`, machine.call, reread);
    resetSandboxScope();

    machine.reject(new Error(`refused`));
    expect(await registering).toBe(false);
    expect(runnerPressState()).toEqual({ busy: new Set(), notes: {} });
    expect(reread).not.toHaveBeenCalled();
});
