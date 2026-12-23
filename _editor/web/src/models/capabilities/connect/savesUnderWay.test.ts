import { type CapabilityCatalogEntry, instancesOf } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ConnectRun } from "./connectRun";
import type { NoticeModel } from "@intentic/ui";
import { forgetOperations, runOperation } from "../../../workbench/operations/operations";
import { addsUnderWay, settledOnes, withOnesUnderWay } from "./savesUnderWay";

// The daemon lists a connection as soon as it is stored, which is before its add ends: these are what keep that half-made
// row from being drawn as a broken connection beside the form still making it.

const RUN: ConnectRun = { id: `github`, adding: true, service: `GitHub`, checks: true, step: `apply` };
const listed = (id: string): CapabilitySummary => ({ id, kind: `cli`, status: { state: `pending`, detail: `applying` }, config: {}, secrets: [] });
const LIST = [listed(`github`), listed(`slack`)];

const TILE: CapabilityCatalogEntry = {
    id: `github`,
    name: `GitHub`,
    category: `code`,
    description: `Issues`,
    kind: `cli`,
    fields: [
        { key: `provider`, label: `Provider`, value: `github` },
        { key: `token`, label: `Token`, secret: true },
    ],
};

const saving = (tile: string, progress: ConnectRun): (() => void) => {
    let end: () => void = () => undefined;
    void runOperation<void, NoticeModel, ConnectRun>(`capabilities/${tile}/save`, {
        what: `Connecting`,
        failed: `failed`,
        progress,
        task: () => new Promise<void>((resolve) => (end = resolve)),
    });
    return () => end();
};
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
afterEach(forgetOperations);

it(`leaves a connection out of its tile's list, and on its way in the others, until its add ends`, async () => {
    const end = saving(`github`, RUN);
    await settle();

    expect([...addsUnderWay().keys()]).toEqual([`github`]);
    expect(settledOnes(LIST, addsUnderWay()).map(({ id }) => id)).toEqual([`slack`]);
    expect(withOnesUnderWay(LIST, addsUnderWay(), [TILE]).map(({ status }) => status)).toEqual([{ state: `pending`, settling: true }, LIST[1]!.status]);

    end();
    await settle();
    expect(addsUnderWay().size).toBe(0);
    expect(settledOnes(LIST, addsUnderWay())).toBe(LIST);
});

it(`leaves an edit's connection where it is: it exists, whatever is being changed on it`, async () => {
    const end = saving(`github`, { ...RUN, adding: false });
    await settle();
    expect(addsUnderWay().size).toBe(0);
    end();
});

it(`lists one its service is still being asked about, on the tile it was pressed on`, async () => {
    const end = saving(`github`, { ...RUN, step: `check` });
    await settle();
    const listed = withOnesUnderWay([], addsUnderWay(), [TILE]);
    expect(instancesOf(TILE, listed).map(({ id, status }) => [id, status.settling])).toEqual([[`github`, true]]);
    end();
});
