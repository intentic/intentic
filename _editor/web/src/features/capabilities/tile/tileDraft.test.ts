import { CAPABILITY_CATALOG } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { effectScope, ref } from "vue";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";
import { useTileDraft } from "./tileDraft";

// The new row: its form while the reader fills it in, its steps alone when its save was pressed elsewhere, and out of the
// way once its connection has a row of its own.

const RUN: ConnectRun = { id: `ops`, adding: true, service: `SSH`, checks: false, step: `apply` };
const OPS: CapabilitySummary = { id: `ops`, kind: `ssh`, status: { state: `active` }, config: {}, secrets: [] };

const draftOf = (over: { tile?: string; adding?: boolean; unseen?: boolean; making?: boolean; instances?: CapabilitySummary[]; editing?: CapabilitySummary; gone?: string }) => {
    const scope = effectScope();
    const draft = scope.run(() =>
        useTileDraft({
            selected: ref(CAPABILITY_CATALOG.find((entry) => entry.id === (over.tile ?? `ssh`))),
            editing: ref(over.editing),
            adding: ref(over.adding ?? false),
            instances: ref(over.instances ?? []),
            making: ref(over.making === true ? new Map([[`ssh`, RUN]]) : new Map()),
            saving: { run: ref(over.making === true ? RUN : undefined), unseen: ref(over.unseen ?? false) } as unknown as Parameters<typeof useTileDraft>[0][`saving`],
            savedName: ref(`typed`),
            effects: ref([{ kind: `mcp` }]),
            gone: ref(over.gone),
        }),
    )!;
    scope.stop();
    return draft;
};

it(`holds the form while a new connection is filled in, its name the one typed`, () => {
    const draft = draftOf({ adding: true });
    expect([draft.draftOpen.value, draft.draftRun.value, draft.draftName.value, draft.offersAdd.value]).toEqual([true, undefined, `typed`, false]);
    // The form lists what connecting adds itself, so the cards under it do not.
    expect([draft.contextWhole.value, draft.contextEffects.value]).toEqual([true, []]);
});

it(`shows the steps alone for an add pressed elsewhere, or while another row is read`, () => {
    const reopened = draftOf({ adding: true, making: true, unseen: true });
    expect([reopened.draftOpen.value, reopened.draftRun.value, reopened.draftName.value, reopened.connecting.value]).toEqual([true, RUN, `ops`, true]);
    const beside = draftOf({ making: true, instances: [{ ...OPS, id: `other` }], editing: { ...OPS, id: `other` } });
    expect([beside.draftOpen.value, beside.draftRun.value]).toEqual([true, RUN]);
});

it(`says the last connection went only while nothing is listed or being made`, () => {
    expect(draftOf({ gone: `ops` }).removedHere.value).toBe(`ops`);
    expect(draftOf({ gone: `ops`, adding: true }).removedHere.value).toBeUndefined();
    expect(draftOf({ gone: `ops`, instances: [OPS] }).removedHere.value).toBeUndefined();
});

it(`offers another beside what is listed, and no new row on a one-per-sandbox tile`, () => {
    const listed = draftOf({ instances: [OPS] });
    expect([listed.offersAdd.value, listed.formOpen.value, listed.contextWhole.value]).toEqual([true, false, false]);
    const sole = draftOf({ tile: `docker`, adding: true });
    expect([sole.draftOpen.value, sole.formOpen.value, sole.contextWhole.value]).toEqual([false, true, true]);
});
