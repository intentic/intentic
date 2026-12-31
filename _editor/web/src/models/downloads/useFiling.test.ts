// What a press downloads: this sandbox's own model where somebody asked for it, and never a gigabyte where a connected one does the job.
import "@intentic/testing/dom";
import type { Filing } from "@intentic/sandbox-contract/schemas/filing";
import { ref } from "vue";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup } from "../../testing/inSetup";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const HAIKU = { provider: `claude`, model: `claude-haiku-4-5-20251001` };
let held: Filing;
const add = jest.fn(async () => undefined);
const tryFiling = jest.fn(async () => held);
const setFiling = jest.fn(async ({ on }: { on?: boolean }) => (held = { ...held, on: on ?? held.on }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ downloads: { tryFiling, setFiling } }) }));
jest.doMock(`../capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities: ref([]), add }) }));
const { useFiling } = await import(`./useFiling`);

let leave = (): void => undefined;
const filingOn = (runsOn: Filing[`runsOn`]) => {
    held = { on: false, dismissed: false, model: { id: `d1`, label: `d1 2B`, bytes: 1_000, state: `missing` }, runsOn, folders: [], rules: [], writes: false };
    queryClient.setQueryData(rpcKey(`downloads.filing`), held);
    const { result, stop } = inSetup(() => useFiling());
    leave = stop;
    return result;
};

beforeEach(() => jest.clearAllMocks());
afterEach(() => {
    leave();
    queryClient.clear();
});

it(`tried with the sandbox's own model, gets that first; tried with the connected one, gets nothing`, async () => {
    const { tryIt } = filingOn([HAIKU]);
    await tryIt(false);
    expect(add).not.toHaveBeenCalled();
    await tryIt(true);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ kind: `localmodel`, config: { model: `d1` } }));
    expect(tryFiling).toHaveBeenCalledTimes(2);
});

it(`turned on, gets a model only where nothing connected can do it`, async () => {
    await filingOn([HAIKU]).turn(true);
    expect(add).not.toHaveBeenCalled();
    leave();
    queryClient.clear();
    await filingOn([]).turn(true);
    expect(add).toHaveBeenCalledTimes(1);
});

it(`enabling reformatting for a preview leaves filing off`, async () => {
    const { setReformat, filing } = filingOn([HAIKU]);
    await setReformat(true);
    expect(setFiling).toHaveBeenCalledWith({ reformat: true });
    expect(filing.value?.on).toBe(false);
    expect(add).not.toHaveBeenCalled();
    expect(tryFiling).not.toHaveBeenCalled();
});
