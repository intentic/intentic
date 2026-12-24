// AN EXTENSION'S WORK, SAVES AND RECEIPTS IN THE EDITOR'S OWN LEDGER, QUEUE AND LANE (`api.operations`, `api.autosave`,
// `api.notify`, 2.76.0). A view here is an effect scope, what a component's setup is and its unmount stops. What is
// pinned: an extension reaches only its own keys, a run outlives the view that started it, a run that ends unwatched
// says so in a receipt, and a waiting save goes when the page does.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import { effectScope, type EffectScope } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { autosave, autosaveOf, forgetAutosaves } from "../../workbench/autosave/autosave";
import { installNavigation } from "../../workbench/navigation/navigation";
import { useNotifications } from "../../workbench/notifications/notifications";
import type { Undertaking, UndertakingClaim, UndertakingSettle } from "@intentic/sandbox-contract/schemas/undertakings";
import { forgetOperations, keepOperationRecords, operationAt, startOperation } from "../../workbench/operations/operations";
import { deactivateExtension } from "../apiImpl";
import { extensionKeyRoot, extensionSessionApi } from "../sessionApi";

const BOX = `a1b2c3d4e5f6`;

// The page a run was started from, which its receipt's Show goes back to.
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] });
installNavigation(router);

// One extension's doors as its activation hands them out.
const doors = (name: string) => extensionSessionApi(`acme.${name}`, (disposable) => disposable);

// A promise the test settles by hand, so a run can be left mid-flight while views come and go.
const held = <T>() => Promise.withResolvers<T>();

// What a task or a write may throw that is not an Error, which an extension is handed as one.
const NOT_AN_ERROR: string = `refused`;

interface Mounted<V> {
    readonly view: V;
    readonly scope: EffectScope;
}

const mount = <V>(setup: () => V): Mounted<V> => {
    const scope = effectScope();
    const view = scope.run(setup);
    if (view === undefined) {
        throw new Error(`the view did not set up`);
    }
    return { view, scope };
};

beforeEach(async () => {
    activeSandboxId.value = BOX;
    await router.push(`/s/${BOX}/ext/ci`);
});

afterEach(() => {
    jest.useRealTimers();
    forgetOperations();
    forgetAutosaves();
    useNotifications().dismissReceipt();
    deactivateExtension(`acme.ci`);
});

describe(`an extension's keys`, () => {
    it(`are its own: filed under its id, out of every other extension's reach and the editor's`, async () => {
        const ci = doors(`ci`);
        const cd = doors(`cd`);
        const work = held<string>();
        const deploying = ci.operations.start(`deploy/web`, { what: `Deploying web`, failed: `Couldn't deploy web`, task: () => work.promise });

        expect(ci.operations.at(`deploy/web`)?.key).toBe(`deploy/web`);
        expect(ci.operations.running(`deploy`)).toBe(true);
        expect(operationAt(`${extensionKeyRoot(`acme.ci`)}/deploy/web`)?.state).toBe(`running`);
        // The same words name nothing of another extension's, nor of the editor's own.
        expect(cd.operations.at(`deploy/web`)).toBeUndefined();
        expect(cd.operations.running(``)).toBe(false);
        expect(operationAt(`deploy/web`)).toBeUndefined();

        // Each starts its own: one extension's run does not hold another's key busy, nor the editor's.
        const theirs = await cd.operations.start(`deploy/web`, { what: `Deploying web`, failed: `No`, task: async () => `cd's` });
        expect(theirs.kind).toBe(`ran`);
        expect((await startOperation(`deploy/web`, { what: `Deploying web`, failed: `No`, task: async () => undefined }))?.state).toBe(`done`);
        expect(ci.operations.running(`deploy`)).toBe(true);

        work.resolve(`deployed`);
        expect(await deploying).toMatchObject({ kind: `ran`, run: { key: `deploy/web`, state: `done`, value: `deployed` } });
        expect(cd.operations.under(``).map((run) => run.value)).toEqual([`cd's`]);
    });

    it(`hold its saves apart too: a flush of all of them leaves another extension's and the editor's waiting`, async () => {
        jest.useFakeTimers();
        const ci = doors(`ci`);
        const cd = doors(`cd`);
        const sent: string[] = [];
        const write = async (value: string): Promise<void> => void sent.push(value);
        ci.autosave.save(`roles/work`, `ci's`, write, 400);
        cd.autosave.save(`roles/work`, `cd's`, write, 400);
        autosave(`roles/work`, `the editor's`, write, 400);
        expect(ci.autosave.of(`roles/work`)).toEqual({ state: `waiting` });

        await ci.autosave.flush();
        expect(sent).toEqual([`ci's`]);
        expect(ci.autosave.of(`roles/work`)).toBeUndefined();
        expect(cd.autosave.of(`roles/work`)).toEqual({ state: `waiting` });
        expect(autosaveOf(`roles/work`)).toEqual({ state: `waiting` });
    });
});

describe(`a run`, () => {
    it(`that ends with no view watching says so in a receipt, and waits for the next view`, async () => {
        const { operations } = doors(`ci`);
        const { receipt } = useNotifications();
        const work = held<string>();
        const pushing = operations.start(`push/root`, {
            what: `Pushing feature`,
            failed: `Couldn't push feature`,
            done: () => `Pushed feature`,
            task: () => work.promise,
        });
        work.reject(new Error(`pre-push hook exited 1`));
        expect(await pushing).toMatchObject({
            kind: `ran`,
            run: { state: `failed`, failure: { title: `Couldn't push feature`, detail: `pre-push hook exited 1` } },
        });
        expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't push feature`, detail: `pre-push hook exited 1` });
        // Its Show goes back to the page it was started from.
        await router.push(`/s/${BOX}/agents`);
        await receipt.value?.actions?.[0]?.run();
        await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(`/s/${BOX}/ext/ci`));

        const next = mount(() => operations.use(`push/root`));
        expect(next.view.failure.value?.title).toBe(`Couldn't push feature`);
        next.scope.stop();
        expect(operations.at(`push/root`)).toBeUndefined();
    });

    it(`fails with the extension's own shape, and its receipt reads the notice inside it`, async () => {
        const { operations } = doors(`ci`);
        const { receipt } = useNotifications();
        const ended = await operations.start<void, { readonly notice: { readonly title: string }; readonly command: string }>(`fix`, {
            what: `Fixing`,
            failed: (error, lines) => ({ notice: { title: `Couldn't fix` }, command: `${error.message} after ${lines.length}` }),
            task: () => Promise.reject(NOT_AN_ERROR),
        });
        expect(ended.kind === `ran` && ended.run.failure).toEqual({ notice: { title: `Couldn't fix` }, command: `${NOT_AN_ERROR} after 0` });
        expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't fix` });
    });
});

// THE SANDBOX'S RECORD OF A RUN (`record`, 2.77.0): an extension's run that asks for one claims its key there under the
// extension's own root, and one going elsewhere under that root is busy here and followed to its end.
describe(`a run kept by the sandbox`, () => {
    it(`claims its key under the extension's root, and a run going elsewhere is busy here until its record settles`, async () => {
        const claims: UndertakingClaim[] = [];
        const settled: UndertakingSettle[] = [];
        const now = Date.now();
        let elsewhere: Undertaking = {
            key: `ext/acme.ci/deploy/prod`,
            id: `r1`,
            what: `Deploying prod`,
            state: `running`,
            progress: `half way`,
            lines: [],
            mine: false,
            startedAt: now,
            updatedAt: now,
        };
        let wake = (): void => undefined;
        keepOperationRecords({
            claim: async (_, input) => {
                claims.push(input);
                return input.key === elsewhere.key
                    ? { claim: `refused`, undertaking: elsewhere }
                    : {
                          claim: `claimed`,
                          undertaking: { ...elsewhere, key: input.key, id: `r2`, what: input.what, mine: true },
                          lease: `lease`,
                          serves: true,
                      };
            },
            report: async () => `held`,
            settle: async (_, input) => {
                settled.push(input);
                return `held`;
            },
            list: async () => ({ undertakings: [elsewhere], now: Date.now() }),
            moved: (_, signal) =>
                new Promise((resolve) => {
                    wake = resolve;
                    signal.addEventListener(`abort`, () => resolve(), { once: true });
                }),
            kept: () => true,
        });
        const { operations } = doors(`ci`);

        // The task is handed the record to name on the request doing its work; a refusal the sandbox settles it with reads
        // as the extension's own sentence.
        let named: string | undefined;
        const pushed = await operations.start(`push/main`, {
            what: `Pushing main`,
            failed: `No`,
            quiet: true,
            record: {},
            task: async (report) => {
                named = report.undertaking;
                return `pushed`;
            },
        });
        expect(pushed).toMatchObject({ kind: `ran`, run: { key: `push/main`, state: `done`, value: `pushed` } });
        expect(claims[0]).toMatchObject({ key: `ext/acme.ci/push/main`, what: `Pushing main`, failed: `No` });
        expect(named).toBe(`lease`);
        await waitFor(() => expect(settled).toEqual([{ key: `ext/acme.ci/push/main`, lease: `lease`, outcome: { state: `done`, value: `pushed` } }]));

        let ranHere = false;
        const again = await operations.start(`deploy/prod`, {
            what: `Deploying prod`,
            failed: `No`,
            record: {},
            task: async () => {
                ranHere = true;
                return `deployed`;
            },
        });
        expect(again).toMatchObject({ kind: `refused`, running: { key: `deploy/prod`, state: `running`, progress: `half way` } });
        expect(ranHere).toBe(false);

        elsewhere = { ...elsewhere, state: `failed`, failure: { title: `The deploy was refused` }, updatedAt: Date.now() + 1 };
        wake();
        await waitFor(() => expect(operations.at(`deploy/prod`)).toMatchObject({ state: `failed`, failure: { title: `The deploy was refused` } }));
    });
});

describe(`an extension's waiting save`, () => {
    it(`goes when the page does, before its delay is out`, async () => {
        jest.useFakeTimers();
        const { autosave: saves } = doors(`ci`);
        const sent: string[] = [];
        saves.save(`settings/web`, `{"retries":3}`, async (value) => void sent.push(value), 10_000);
        window.dispatchEvent(new Event(`pagehide`));
        await advanceTimersByTimeAsync(0);
        expect(sent).toEqual([`{"retries":3}`]);
        expect(saves.of(`settings/web`)).toBeUndefined();
    });

    it(`keeps its refusal, as an Error whatever the write threw, until the key's next change`, async () => {
        const { autosave: saves } = doors(`ci`);
        saves.save(`settings/web`, `x`, () => Promise.reject(NOT_AN_ERROR), 10);
        await saves.flush(`settings/web`);
        const record = saves.of(`settings/web`);
        expect(record?.state === `failed` && record.error.message).toBe(NOT_AN_ERROR);
    });
});
