import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { OperationLedger, placeOf } from "./operationLedger";
import { restartFinished, restartsLeft, type RestartWork } from "./operationRestarts";
import { type LedgerNote, LedgerWindowLink } from "./operationWindows";
import { forgetOperations, holdOperation, RestartUnsettled, startOperation } from "./operations";

// Needs jsdom: the whole point is surviving the container that serves this page, which it does in localStorage.

const quiet = { title: `Restarting onto the image you built`, detail: `About half a minute, then this page reconnects.` };
const KEY = `sandbox/work/swap`;
const MIRROR = `intentic.restart.sbx-1.${KEY}`;
const ask = (task: () => Promise<void>, untilAnswered = true) =>
    startOperation(KEY, { what: `Updating this sandbox`, failed: `No`, quiet: true, endsInRestart: { quiet, untilAnswered }, task });

const before = activeSandboxId.value;
beforeEach(() => {
    localStorage.clear();
    activeSandboxId.value = `sbx-1`;
});

afterEach(() => {
    forgetOperations();
    localStorage.clear();
    activeSandboxId.value = before;
});

describe(`a run that ends in a restart`, () => {
    it(`is mirrored while it goes, and gone from storage once it ends`, async () => {
        const held = holdOperation(KEY, { what: `Updating this sandbox`, endsInRestart: { quiet } });
        expect(JSON.parse(localStorage.getItem(MIRROR) ?? `null`)).toMatchObject({ sandbox: `sbx-1`, id: KEY, what: `Updating this sandbox`, quiet });
        held.end();
        await nextTick();
        expect(localStorage.getItem(MIRROR)).toBeNull();
        expect(restartsLeft(`sbx-1`)).toEqual([]);
    });

    it(`leaves the restart expected where its task ended at the ask, until the sandbox answers`, async () => {
        await ask(async () => {});
        expect(restartsLeft(`sbx-1`)).toMatchObject([{ what: `Updating this sandbox`, carried: false }]);
        expect(localStorage.getItem(MIRROR)).not.toBeNull();
        restartFinished(`sbx-2`);
        expect(restartsLeft(`sbx-1`)).toHaveLength(1);
        restartFinished(`sbx-1`);
        expect(restartsLeft(`sbx-1`)).toEqual([]);
        expect(localStorage.getItem(MIRROR)).toBeNull();
    });

    it(`expects nothing of a refused ask, but does of a task that could not tell`, async () => {
        await ask(() => Promise.reject(new Error(`no`)));
        expect(restartsLeft(`sbx-1`)).toEqual([]);
        await ask(() => Promise.reject(new RestartUnsettled(`lost contact`)), false);
        expect(restartsLeft(`sbx-1`)).toHaveLength(1);
    });

    // The platform's yes can arrive after the machine is already back.
    it(`expects nothing more where the sandbox went and answered before the ask came back`, async () => {
        await ask(async () => restartFinished(`sbx-1`));
        expect(restartsLeft(`sbx-1`)).toEqual([]);
    });

    it(`is left alone by the sandbox answering, which it does for the whole of a build`, () => {
        holdOperation(KEY, { what: `Updating this sandbox`, endsInRestart: { quiet } });
        restartFinished(`sbx-1`);
        expect(localStorage.getItem(MIRROR)).not.toBeNull();
    });

    // A run is shown in every window, and so is the restart it leaves behind: the window that ran it may be the one closed.
    it(`leaves its restart expected in every window it was shown in`, async () => {
        const listeners: ((note: LedgerNote) => void)[] = [];
        const channel = { post: (note: LedgerNote) => listeners.forEach((heard) => heard(structuredClone(note))), listen: (heard: (note: LedgerNote) => void) => void listeners.push(heard) };
        const [one, two] = [new OperationLedger(`one`), new OperationLedger(`two`)];
        for (const ledger of [one, two]) {
            void new LedgerWindowLink(ledger, { role: `main`, channel });
        }
        const place = placeOf(KEY, `sbx-1`);
        await one.start(place, { what: `Updating`, failed: `No`, endsInRestart: { quiet, untilAnswered: true }, task: async () => {} }, {}, (start) => start);
        expect(two.entries.get(place.address)?.endsInRestart?.quiet).toEqual(quiet);
        expect(restartsLeft(`sbx-1`)).toHaveLength(1);
    });
});

describe(`a reader who reloads mid-swap`, () => {
    const stored = (over: Partial<RestartWork> = {}): string =>
        JSON.stringify({ sandbox: `sbx-1`, id: KEY, what: `Updating this sandbox`, quiet, startedAt: Date.now(), ...over });
    // A fresh import is the reload: storage is read once, at module load, exactly as the new page does.
    const reload = (): Promise<typeof import("./operationRestarts")> => freshImport("./operationRestarts", import.meta.url);

    it(`still knows why the sandbox is quiet, and never claims the work is followed here`, async () => {
        localStorage.setItem(MIRROR, stored());
        const again = await reload();
        expect(again.restartsLeft(`sbx-1`)).toMatchObject([{ quiet, carried: true }]);
        again.restartFinished(`sbx-1`);
        expect(again.restartsLeft(`sbx-1`)).toEqual([]);
        expect(localStorage.getItem(MIRROR)).toBeNull();
    });

    it(`does not take a silence for a restart that could not happen yet when the page went`, async () => {
        localStorage.setItem(MIRROR, stored({ notYet: true }));
        const again = await reload();
        expect(again.restartsLeft(`sbx-1`)).toMatchObject([{ notYet: true, carried: true }]);
    });

    // The swap that updates the editor is the one a record written by the older editor waits through.
    it(`reads the record an editor from before the ledger kept them wrote`, async () => {
        const old = `intentic.restart.sbx-1.recreate`;
        localStorage.setItem(old, JSON.stringify({ sandbox: `sbx-1`, id: `recreate`, what: `Updating this sandbox`, quiet, untilAnswered: true, startedAt: Date.now() }));
        const again = await reload();
        expect(again.restartsLeft(`sbx-1`)).toMatchObject([{ quiet, carried: true }]);
        again.restartFinished(`sbx-1`);
        expect(localStorage.getItem(old)).toBeNull();
    });

    it(`drops a record too old to be what the silence is, and anything in that key that isn't a record`, async () => {
        localStorage.setItem(MIRROR, stored({ startedAt: Date.now() - 2 * 60 * 60_000 }));
        localStorage.setItem(`intentic.restart.sbx-1.recreate`, `{"sandbox":"sbx-1"}`);
        const again = await reload();
        expect(again.restartsLeft(`sbx-1`)).toEqual([]);
        expect(localStorage.getItem(MIRROR)).toBeNull();
        expect(localStorage.getItem(`intentic.restart.sbx-1.recreate`)).toBeNull();
    });
});
