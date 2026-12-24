// A HUB ROW'S TURNING MARK, read off the operations ledger. What is pinned here is which row a run belongs to, and how a
// row with several runs describes itself; that a run outlives the section that started it is the ledger's own promise.
import { nextTick } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { forgetOperations, holdOperation } from "../operations/operations";
import { hubWorkKey } from "../operations/hubSection";
import { hubWorkRunning } from "./hubWork";

const DEVICES = hubWorkKey(`sandbox`, `devices`);
const ENVIRONMENT = hubWorkKey(`sandbox`, `environment`);

afterEach(forgetOperations);

// A run under the row, and its end. Ended, it is filed so a tick later, as any run is.
let runs = 0;
const begin = (key: string, what: string): (() => Promise<void>) => {
    runs += 1;
    const held = holdOperation(`run/${runs}`, { what }, { hub: key });
    return async () => {
        held.end();
        await nextTick();
    };
};

// The ledger follows the window's clock from the next flush after a run begins, as every useNow reader does; a row is
// read at render, after it. Until then it reads where its clock last stood, which an earlier test may have mocked ahead.
const begun = async (key: string, what: string): Promise<() => Promise<void>> => {
    const end = begin(key, what);
    await nextTick();
    return end;
};

it(`keeps one row's runs off another's`, async () => {
    const end = await begun(ENVIRONMENT, `Rebuilding from your checkout`);
    expect(hubWorkRunning(DEVICES)).toBeUndefined();
    expect(hubWorkRunning(ENVIRONMENT)).toBe(`Rebuilding from your checkout`);
    await end();
});

// A rebuild runs on the box it was started on: another sandbox's row does not turn for it, and the first box's still
// does once it is back on screen.
it(`marks a sandbox's row only for the work begun on that sandbox`, async () => {
    activeSandboxId.value = `box-a`;
    const end = begin(ENVIRONMENT, `Rebuilding from your checkout`);
    activeSandboxId.value = `box-b`;

    expect(hubWorkRunning(ENVIRONMENT, `box-b`)).toBeUndefined();
    expect(hubWorkRunning(ENVIRONMENT, `box-a`)).toBe(`Rebuilding from your checkout`);
    // A row about no one sandbox (the settings hub's) counts it wherever it began.
    expect(hubWorkRunning(ENVIRONMENT)).toBe(`Rebuilding from your checkout`);
    await end();
    activeSandboxId.value = undefined;
});
