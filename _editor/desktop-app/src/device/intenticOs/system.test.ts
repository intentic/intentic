import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { OsRunEnd, OsRunEvent } from "../../desktopOs";
import { watch } from "vue";
import { registerDesktopCatalog } from "../../i18n";
import { BOOTED, STAGED } from "./golden.testing";
import { stubMediaQueries } from "../../mediaQueries.testing";

stubMediaQueries();

// This system as a window holds it: every change any window starts heard line by line, its end said once whichever of its
// answer and its last event comes first. The app is Tauri's own IPC mock.

await registerDesktopCatalog();

const load = () => freshImport<typeof import("./system")>("./system", import.meta.url);

const ended = (fields: Partial<OsRunEnd> = {}): OsRunEnd => ({
    verb: `update`,
    apply: false,
    outcome: `done`,
    code: 0,
    timedOut: false,
    reason: null,
    log: `/logs/os.log`,
    ran: true,
    ...fields,
});
const exit = (end: OsRunEnd): OsRunEvent => ({ kind: `exit`, ...end });

let calls: { command: string; args: Record<string, unknown> }[] = [];
let status: IntenticOsStatus | null | Error = BOOTED;
let yes = true;
let changing: () => OsRunEnd | Promise<OsRunEnd> = () => ended();
let showing: () => null = () => null;

const asked = (command: string) => calls.filter((call) => call.command === command);
/** What was asked, in the order it was, each answered with `yes` as it comes up. */
let questions: string[] = [];
/** A window with somebody at it, who answers every question it puts up. */
const loadAnswered = async () => {
    const system = await load();
    watch(
        system.osQuestion,
        (asking) => {
            if (asking !== undefined) {
                questions.push(`${asking.title} ${asking.body}`);
                asking.answer(yes);
            }
        },
        { flush: `sync` },
    );
    return system;
};

beforeEach(() => {
    calls = [];
    status = BOOTED;
    yes = true;
    questions = [];
    changing = () => ended();
    mockIPC((command, args) => {
        // SAFETY: every command this store invokes passes a plain object of named arguments, or none.
        const sent = (args ?? {}) as Record<string, unknown>;
        calls.push({ command, args: sent });
        switch (command) {
            case `os_status`:
                if (status instanceof Error) {
                    throw status;
                }
                return status;
            case `os_update`:
            case `os_reboot`:
            case `os_reboot_to_recovery`:
            case `os_shutdown`:
                return changing();
            case `os_show_recovery_key`:
                return showing();
            default:
                return null;
        }
    });
});
afterEach(() => clearMocks());

it(`reads what this system is, nothing on a computer that is not Intentic OS, and keeps it through a read that failed`, async () => {
    const system = await load();
    await system.loadOs();
    expect(system.osState.value?.version).toBe(`2026.10.13.0`);

    status = new Error(`ic os status did not answer within 30s`);
    await system.loadOs();
    expect(system.osState.value?.version).toBe(`2026.10.13.0`);

    status = null;
    await system.loadOs();
    expect(system.osState.value).toBeUndefined();
});

it(`reads again on the page's timer only once the status is old, or while the boot's health is still to be judged`, async () => {
    const system = await load();
    // Nothing to follow on a computer that is not Intentic OS.
    status = null;
    await system.loadOs();
    system.followOs(Date.now() + system.OS_REREAD_MS);
    expect(asked(`os_status`)).toHaveLength(1);

    status = BOOTED;
    await system.loadOs();
    system.followOs();
    expect(asked(`os_status`)).toHaveLength(2);
    system.followOs(Date.now() + system.OS_REREAD_MS);
    await waitFor(() => expect(asked(`os_status`)).toHaveLength(3));

    status = { ...BOOTED, health: { verdict: `unknown`, failed: [] } };
    await system.loadOs();
    system.followOs();
    await waitFor(() => expect(asked(`os_status`)).toHaveLength(5));
});

it(`restarts into a staged update only at the reader's yes, saying every sandbox restarts and its turns resume`, async () => {
    const system = await loadAnswered();
    status = STAGED;
    await system.loadOs();

    yes = false;
    await system.restartOs();
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(`Every sandbox on this computer restarts with it, and their running turns resume after.`);
    expect(asked(`os_update`)).toHaveLength(0);
    expect(system.osRun.value).toBeUndefined();

    yes = true;
    changing = () => ended({ apply: true });
    showing = () => null;
    await system.restartOs();
    expect(asked(`os_update`)).toEqual([{ command: `os_update`, args: { apply: true } }]);
    expect(system.osRunEnd.value).toEqual(ended({ apply: true }));
    expect(system.osRun.value).toBeUndefined();
});

it(`restarts into a queued rollback with a plain restart, naming the version it goes back to`, async () => {
    const system = await loadAnswered();
    status = { ...BOOTED, rollbackQueued: true, rebootRequired: true };
    await system.loadOs();
    changing = () => ended({ verb: `reboot`, apply: true });
    await system.restartOs();
    expect(questions[0]).toContain(`version 2026.10.06.0`);
    expect(asked(`os_reboot`)).toHaveLength(1);
    expect(asked(`os_rollback`)).toHaveLength(0);
});

it(`restarts into the recovery menu once the reader says yes`, async () => {
    const system = await loadAnswered();
    await system.loadOs();
    yes = false;
    await system.restartToRecovery();
    expect(asked(`os_reboot_to_recovery`)).toHaveLength(0);

    yes = true;
    changing = () => ended({ verb: `recovery`, apply: true });
    await system.restartToRecovery();
    expect(asked(`os_reboot_to_recovery`)).toHaveLength(1);
    expect(asked(`os_reboot`)).toHaveLength(0);
    expect(system.osRunEnd.value).toEqual(ended({ verb: `recovery`, apply: true }));
});

it(`asks for the recovery key on the screen and reads the status once it is gone from there`, async () => {
    const system = await load();
    status = { ...BOOTED, keyOnPaper: false };
    await system.loadOs();
    showing = () => {
        status = { ...BOOTED, keyOnPaper: true };
        return null;
    };
    await system.showRecoveryKey();
    expect(asked(`os_show_recovery_key`)).toHaveLength(1);
    expect(system.osState.value?.keyOnPaper).toBe(true);

    showing = () => {
        throw new Error(`the system did not answer within 10s`);
    };
    await system.showRecoveryKey();
    expect(system.osKeyError.value).toContain(`did not answer`);
});

it(`takes a second question for a no to the first, and asks nothing while a change runs`, async () => {
    const system = await load();
    await system.loadOs();
    const first = system.restartOs();
    const second = system.shutDownOs();
    await first;
    expect(asked(`os_reboot`)).toHaveLength(0);
    system.osQuestion.value?.answer(true);
    await second;
    expect(asked(`os_shutdown`)).toHaveLength(1);

    system.hearOsRun({ kind: `started`, verb: `update`, apply: false, channel: null });
    await system.restartOs();
    expect(system.osQuestion.value).toBeUndefined();
    expect(asked(`os_reboot`)).toHaveLength(0);
});

it(`follows a change another window started, line by line, to its end`, async () => {
    const system = await load();
    await system.loadOs();
    system.hearOsRun({ kind: `started`, verb: `update`, apply: false, channel: null });
    system.hearOsRun({ kind: `line`, verb: `update`, stream: `stdout`, text: `pulling 2026.10.20.0` });
    expect(system.osRun.value).toEqual({ verb: `update`, apply: false, lines: [`pulling 2026.10.20.0`] });

    // While it runs, this window starts nothing of its own.
    await system.downloadOsUpdate();
    expect(asked(`os_update`)).toHaveLength(0);

    status = STAGED;
    system.hearOsRun(exit(ended()));
    expect(system.osRun.value).toBeUndefined();
    expect(system.osRunEnd.value).toEqual(ended());
    await waitFor(() => expect(system.osState.value?.staged?.version).toBe(`2026.10.20.0`));
});

it(`says its own change's end once, whether its last event or its answer comes first, and no late line brings it back`, async () => {
    const system = await load();
    await system.loadOs();
    let hear: (event: OsRunEvent) => void = () => undefined;
    changing = () => {
        // As the app tells every window, this one included, before it answers.
        hear({ kind: `started`, verb: `update`, apply: false, channel: null });
        hear({ kind: `line`, verb: `update`, stream: `stdout`, text: `staged` });
        return ended();
    };
    hear = system.hearOsRun;
    await system.downloadOsUpdate();
    expect(system.osRun.value).toBeUndefined();
    expect(system.osRunEnd.value).toEqual(ended());

    // Its exit and a last line, arriving after the answer: nothing the answer did not say.
    system.hearOsRun({ kind: `line`, verb: `update`, stream: `stderr`, text: `late` });
    system.hearOsRun(exit(ended()));
    expect(system.osRun.value).toBeUndefined();
    expect(system.osRunEnd.value).toEqual(ended());

    // The next change is heard from its start, as ever.
    system.hearOsRun({ kind: `started`, verb: `update`, apply: false, channel: null });
    system.hearOsRun({ kind: `line`, verb: `update`, stream: `stdout`, text: `again` });
    expect(system.osRun.value?.lines).toEqual([`again`]);
});

it(`leaves another window's change on screen when its own was refused for it, and says a change that never ran`, async () => {
    const system = await load();
    await system.loadOs();
    changing = () => {
        // Another window's change began while this one's was on its way.
        system.hearOsRun({ kind: `started`, verb: `channel`, apply: false, channel: `beta` });
        return ended({ outcome: `busy`, code: null, ran: false, log: null });
    };
    await system.downloadOsUpdate();
    expect(system.osRun.value).toEqual({ verb: `channel`, apply: false, channel: `beta`, lines: [] });
    expect(system.osRunEnd.value?.outcome).toBe(`busy`);
    system.hearOsRun(exit(ended({ verb: `channel` })));
    expect(system.osRun.value).toBeUndefined();

    changing = () => Promise.reject(new Error(`Intentic OS's own ic is not at /usr/bin/ic`));
    await system.downloadOsUpdate();
    expect(system.osRun.value).toBeUndefined();
    expect(system.osRunError.value).toContain(`/usr/bin/ic`);
    system.dismissOsRun();
    expect(system.osRunError.value).toBeUndefined();
});
