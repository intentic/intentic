// Pins the form's submit: what a saved form does next (hand over a pending step, close the row it was in, walk on), that a
// second press while a write is in flight does nothing, that the service is asked before anything is saved, that the
// setup's terminal is offered and never opened, and the wallet's second write to the platform, whose refusal is said
// rather than swallowed. The write is the tile's, in the operations ledger, so a page
// opened again mid-install finds it still busy rather than offering a second write the daemon would refuse.
import "@intentic/testing/dom";
import type { CapabilityRecommendation, CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type AddCapabilityInput, CAPABILITY_CATALOG, type CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { NoticeModel } from "@intentic/ui";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import * as actualWalletPolicy from "./model/walletPolicy";

// The platform's half of a wallet save; every other tile is one write, to the daemon.
const pushWalletPolicy = jest.fn<(config: Readonly<Record<string, string>>) => Promise<void>>(async () => {});
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realWalletPolicy = { ...actualWalletPolicy };
jest.doMock(`./model/walletPolicy`, () => ({ ...realWalletPolicy, pushWalletPolicy }));

const { useCapabilityForm } = await import("./capabilityForm");
const { submitOutcome, useCapabilitySubmit } = await import("./capabilitySubmit");
const { forgetOperations } = await import("../../workbench/operations/operations");

const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;
const SSH = catalogEntry(`ssh`);
const WALLET = catalogEntry(`wallet`);
const connection = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>, status: CapabilityStatus): CapabilitySummary => ({
    id,
    kind,
    status,
    config,
    secrets: [],
});

describe(`what a saved form does next`, () => {
    const pending = connection(`ops`, `ssh`, {}, { state: `pending` });
    const active = connection(`ops`, `ssh`, {}, { state: `active` });
    const cases: [CapabilitySummary | undefined, boolean, ReturnType<typeof submitOutcome>][] = [
        [pending, false, { kind: `hand-off`, added: pending, closeRow: true }],
        [pending, true, { kind: `hand-off`, added: pending, closeRow: false }],
        [active, true, { kind: `close-edit` }],
        [active, false, { kind: `leave` }],
        [undefined, false, { kind: `leave` }],
        [undefined, true, { kind: `close-edit` }],
    ];
    for (const [added, wasEditing, outcome] of cases) {
        it(`${outcome.kind} after ${added?.status.state ?? `nothing listed`}, ${wasEditing ? `editing` : `adding`}`, () => {
            expect(submitOutcome(added, wasEditing)).toEqual(outcome);
        });
    }
});

const scopes: EffectScope[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    pushWalletPolicy.mockClear();
    forgetOperations();
});

// The submit over a real form, with the daemon's streamed apply as `add`: it lists the connection with `status`.
const submitOn = (
    entry: CapabilityCatalogEntry,
    status: CapabilityStatus,
    editing?: CapabilitySummary,
    ownsSandbox = true,
    gpu: Pick<import("./capabilitySubmit").SubmitHost, "preflight" | "hosted" | "capture"> = {},
    walking = true,
) => {
    const capabilities = ref<readonly CapabilitySummary[]>(editing === undefined ? [] : [editing]);
    const add = jest.fn(async (input: AddCapabilityInput, onLine?: (line: Record<string, unknown>) => void) => {
        onLine?.({ kind: `terminal`, session: `install-${input.id}` });
        capabilities.value = [
            ...capabilities.value.filter((listed) => listed.id !== input.id),
            connection(input.id, input.kind, input.config, status),
        ];
    });
    const state = {
        selected: ref<CapabilityCatalogEntry | undefined>(entry),
        editing: ref(editing),
        instances: capabilities,
        capabilities,
        device: ref(``),
        recommendationFor: (): CapabilityRecommendation | undefined => undefined,
        contributionOf: () => undefined,
        error: ref<NoticeModel | null>(null),
    };
    const hands = {
        walk: {
            onwardFrom: jest.fn<(from: CapabilityCatalogEntry) => string | undefined>(() => `docker`),
            leaveTile: jest.fn(),
            walking: ref(walking),
        },
        handOff: jest.fn(),
        stopEditing: jest.fn(),
    };
    const scope = effectScope();
    scopes.push(scope);
    return scope.run(() => {
        const form = useCapabilityForm(state);
        const connected = jest.fn();
        const saving = useCapabilitySubmit({ ...state, form, add, ...hands, connected, ownsSandbox: ref(ownsSandbox), ...gpu });
        return { state, form, add, connected, saving, submit: saving.submit, submitting: saving.submitting, failure: saving.failure, scope, ...hands };
    })!;
};

describe(`a press of submit`, () => {
    it(`refuses a form that cannot go, showing why, and writes nothing`, async () => {
        const { form, add, submit, submitting, state } = submitOn(SSH, { state: `active` });

        await submit();

        expect([add.mock.calls.length, form.attempted.value, submitting.value, state.error.value]).toEqual([0, true, false, null]);
    });

    it(`writes once however often it is pressed while the write is in flight`, async () => {
        const { form, add, submit, submitting } = submitOn(SSH, { state: `active` });
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        let land: () => void = () => undefined;
        add.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));

        const first = submit();
        void submit();
        expect([add.mock.calls.length, submitting.value]).toEqual([1, true]);

        land();
        await first;
        expect(submitting.value).toBe(false);
    });

    it(`is still writing on a page opened again mid-install, and the page that pressed does nothing more once it is gone`, async () => {
        const first = submitOn(SSH, { state: `active` });
        Object.assign(first.form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        let land: () => void = () => undefined;
        first.add.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
        const pressed = first.submit();
        first.scope.stop();

        const again = submitOn(SSH, { state: `active` });
        Object.assign(again.form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        expect(again.submitting.value).toBe(true);
        await again.submit();
        expect(again.add.mock.calls).toEqual([]);

        land();
        await pressed;
        expect(again.submitting.value).toBe(false);
        expect(first.walk.leaveTile.mock.calls).toEqual([]);
    });
});

describe(`an add`, () => {
    it(`sends the form under the name it would be saved as and moves on to the walk's next tile`, async () => {
        const { form, add, submit, walk, handOff } = submitOn(SSH, { state: `active` });
        Object.assign(form.values, { host: ` ops.acme.dev `, user: `ada`, auth: `key`, privateKey: `KEY` });
        form.name.value = `Ops Box`;

        await submit();

        expect(add.mock.calls[0]?.[0]).toEqual({
            id: `Ops-Box`,
            kind: `ssh`,
            config: { host: `ops.acme.dev`, port: `22`, user: `ada`, auth: `key`, privateKey: `KEY`, adminPasswordOf: `user` },
        });
        // Where the walk goes was decided against the queue before the add took the tile out of it.
        expect([walk.onwardFrom.mock.calls, walk.leaveTile.mock.calls, handOff.mock.calls]).toEqual([[[SSH]], [[`docker`]], []]);
        expect(pushWalletPolicy).toHaveBeenCalledTimes(0);
    });

    it(`stays on the tile when the connection is still pending, hands the step over, and closes the new row into the one it became`, async () => {
        const { form, submit, walk, handOff, state, stopEditing } = submitOn(SSH, { state: `pending`, detail: `waiting for the host key` });
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });

        await submit();

        expect(handOff.mock.calls).toEqual([[SSH, state.capabilities.value[0]]]);
        expect([stopEditing.mock.calls.length, walk.leaveTile.mock.calls]).toEqual([1, []]);
    });

    it(`outside the walk, stays on the tile and closes the new row, so the connection shows where it will live`, async () => {
        const { form, submit, walk, stopEditing } = submitOn(SSH, { state: `active` }, undefined, true, {}, false);
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });

        await submit();

        expect([stopEditing.mock.calls.length, walk.leaveTile.mock.calls]).toEqual([1, []]);
    });

    it(`says the add failed, in the daemon's words, and stays where it was`, async () => {
        const { form, add, submit, walk, failure } = submitOn(SSH, { state: `active` });
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        add.mockRejectedValueOnce(new Error(`host key verification failed`));

        await submit();

        expect(failure.value).toEqual({ tone: `danger`, title: `Could not add the connection.`, detail: `host key verification failed` });
        expect(walk.leaveTile.mock.calls).toEqual([]);
    });

    // 2026-11-21: the daemon stores the connection, and the page re-reads the list, before the add's stream ends; the
    // form read its own add as a second connection under that name ("already exists"), as if Add had gone out twice.
    it(`never calls its own connection, listed while the add still writes, a taken name`, async () => {
        const { form, add, submit, walk, state } = submitOn(SSH, { state: `active` });
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        // Typed, as a pairing's card id is: a name nobody chose would follow the list instead of colliding.
        form.name.value = `ops`;
        form.nameEdited.value = true;
        let land: () => void = () => undefined;
        add.mockImplementationOnce(async (input) => {
            state.capabilities.value = [connection(input.id, input.kind, input.config, { state: `active` })];
            await new Promise<void>((resolve) => (land = resolve));
        });

        const pressed = submit();
        expect([add.mock.calls.length, form.nameCollision.value, form.name.value]).toEqual([1, false, `ops`]);

        land();
        await pressed;
        expect([form.nameCollision.value, walk.leaveTile.mock.calls]).toEqual([false, [[`docker`]]]);
    });

    it(`says the name is taken once an add that stored it failed, since the connection is there to open`, async () => {
        const { form, add, submit, state } = submitOn(SSH, { state: `active` });
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });
        form.name.value = `ops`;
        add.mockImplementationOnce(async (input) => {
            state.capabilities.value = [connection(input.id, input.kind, input.config, { state: `error` })];
            throw new Error(`apply failed`);
        });

        await submit();

        expect(form.nameCollision.value).toBe(true);
    });
});

// 2026-12-23: a wrong token was stored and read "ready" until an agent's first call with it; the press now asks first.
describe(`asking the service before saving`, () => {
    const MCP = catalogEntry(`custom`);
    const ANSWERS = { url: `https://mcp.acme.dev/mcp`, token: `tok-1` };
    const asking = (preflight: () => Promise<{ checked: boolean; ok: boolean; message: string; who?: string }>, editing?: CapabilitySummary) => {
        const on = submitOn(MCP, { state: `active` }, editing, true, { preflight }, false);
        Object.assign(on.form.values, ANSWERS);
        return on;
    };

    it(`saves nothing the service refused, says so in its words, and forgets it once an answer changes`, async () => {
        const { form, add, submit, saving, stopEditing, connected } = asking(async () => ({ checked: true, ok: false, message: `mcp.acme.dev answered 401.` }));

        await submit();

        expect([add.mock.calls, stopEditing.mock.calls, connected.mock.calls]).toEqual([[], [], []]);
        expect(saving.failedHere.value).toEqual({ tone: `danger`, title: `Couldn't connect to mcp.acme.dev`, detail: `mcp.acme.dev answered 401.` });
        expect([saving.refused.value, saving.locking.value, form.nameCollision.value]).toEqual([true, false, false]);

        form.values[`token`] = `tok-2`;
        await nextTick();
        expect([saving.refused.value, saving.failure.value]).toEqual([false, undefined]);
    });

    it(`saves without asking again when the reader connects anyway`, async () => {
        const preflight = jest.fn(async () => ({ checked: true, ok: false, message: `nothing is listening there.` }));
        const { add, submit, saving } = asking(preflight);

        await submit();
        await submit({ anyway: true });

        expect([preflight.mock.calls.length, add.mock.calls.length, saving.failure.value]).toEqual([1, 1, undefined]);
    });

    it(`goes on when the service could not be asked, and drops the step`, async () => {
        const { add, submit, connected } = asking(async () => {
            throw new Error(`sandbox unreachable`);
        });

        await submit();

        expect(add.mock.calls.length).toBe(1);
        expect(connected.mock.calls).toEqual([[expect.objectContaining({ checks: false, step: `apply`, who: undefined })]]);
    });

    it(`says which step it is on, whom it asked and who that is, holding the form until it lands`, async () => {
        let answer: () => void = () => undefined;
        let land: () => void = () => undefined;
        const { add, submit, saving, connected } = asking(
            () => new Promise((resolve) => (answer = () => resolve({ checked: true, ok: true, message: `Reached it.`, who: `ada` }))),
        );
        add.mockImplementationOnce(async (_input, onLine) => {
            onLine?.({ kind: `terminal`, session: `cap-custom` });
            onLine?.({ kind: `log`, message: `Registered it.` });
            await new Promise<void>((resolve) => (land = resolve));
        });

        const pressed = submit();
        expect([saving.locking.value, saving.run.value]).toEqual([true, expect.objectContaining({ checks: true, step: `check`, service: `mcp.acme.dev` })]);

        answer();
        await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
        // The terminal its commands run in is offered, never opened over what the reader is looking at.
        expect(saving.run.value).toEqual(expect.objectContaining({ step: `apply`, who: `ada`, session: `cap-custom` }));
        expect(useTerminalPanel().requested.value).toBeUndefined();

        land();
        await pressed;
        expect([saving.locking.value, saving.run.value, connected.mock.calls.length]).toEqual([false, undefined, 1]);
    });

    // The first connection keeps the tile's bare id; the account the service named tells the next one apart.
    it(`names a connection nobody named after the account the service named`, async () => {
        const { form, add, submit, state } = asking(async () => ({ checked: true, ok: true, message: `Reached it.`, who: `Ada` }));
        state.capabilities.value = [connection(`custom`, `mcp`, {}, { state: `active` })];
        await nextTick();
        expect(form.name.value).toBe(`custom-2`);

        await submit();

        expect(add.mock.calls[0]?.[0].id).toBe(`custom-ada`);
    });

    it(`draws no form over a save it did not press, and fills it from what that save left`, async () => {
        const stored: CapabilitySummary = { ...connection(`tools`, `mcp`, { url: `https://old.acme.dev/mcp` }, { state: `active` }) };
        const first = asking(async () => ({ checked: false, ok: false, message: `` }), stored);
        let land: () => void = () => undefined;
        first.add.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
        const pressed = first.submit();
        await waitFor(() => expect(first.add).toHaveBeenCalledTimes(1));
        first.scope.stop();

        const again = submitOn(MCP, { state: `active` }, stored);
        expect([again.saving.unseen.value, again.saving.locking.value, again.form.values[`url`]]).toEqual([true, false, `https://old.acme.dev/mcp`]);

        again.state.editing.value = { ...stored, config: { url: `https://mcp.acme.dev/mcp` } };
        land();
        await pressed;
        await nextTick();
        expect([again.saving.unseen.value, again.form.values[`url`]]).toEqual([false, `https://mcp.acme.dev/mcp`]);
    });
});

describe(`an edit`, () => {
    const ops = connection(`ops`, `ssh`, { host: `ops.acme.dev`, port: `22`, user: `ada`, auth: `key` }, { state: `active` });

    it(`saves over the same connection and stays on the tile so its row can be checked`, async () => {
        const { add, submit, stopEditing, walk } = submitOn(SSH, { state: `active` }, { ...ops, secrets: [`privateKey`] });

        await submit();

        expect(add.mock.calls[0]?.[0].id).toBe(`ops`);
        expect([stopEditing.mock.calls.length, walk.leaveTile.mock.calls]).toEqual([1, []]);
    });

    it(`keeps its own name when the saved connection is pending`, async () => {
        const { form, submit, handOff, stopEditing } = submitOn(SSH, { state: `pending` }, { ...ops, secrets: [`privateKey`] });

        await submit();

        expect([handOff.mock.calls.length, stopEditing.mock.calls.length, form.name.value]).toEqual([1, 0, `ops`]);
    });

    it(`says the save failed in an edit's words`, async () => {
        const { add, submit, failure } = submitOn(SSH, { state: `active` }, { ...ops, secrets: [`privateKey`] });
        add.mockRejectedValueOnce(new Error(`refused`));

        await submit();

        expect(failure.value).toEqual({ tone: `danger`, title: `Could not save that connection.`, detail: `refused` });
    });
});

describe(`the wallet`, () => {
    it(`hands its caps to the platform as a second write`, async () => {
        const { submit, walk } = submitOn(WALLET, { state: `active` });

        await submit();

        expect(pushWalletPolicy.mock.calls).toEqual([
            [{ network: `eip155:8453`, perPaymentMaxUsd: `1.00`, dailyCapUsd: `5.00`, requirePasskey: `off` }],
        ]);
        expect(walk.leaveTile.mock.calls).toEqual([[`docker`]]);
    });

    it(`says the signer still enforces the old caps when the platform refuses them, and stays`, async () => {
        const { submit, walk, failure } = submitOn(WALLET, { state: `active` });
        pushWalletPolicy.mockRejectedValueOnce(new Error(`policy service unavailable`));

        await submit();

        expect(failure.value).toEqual({
            tone: `danger`,
            title: `The tile was saved, but the platform did not take its spending caps, so the signer still enforces the previous ones. Save the tile again to retry.`,
            detail: `policy service unavailable`,
        });
        expect(walk.leaveTile.mock.calls).toEqual([]);
    });

    // The platform files the caps under whoever is signed in, and the signer spends the owner's wallet: a maintainer's
    // save used to cap a wallet of their own, silently, while the tile showed caps nothing enforced.
    it(`refuses a member's save before either write, and says the wallet is the owner's`, async () => {
        const { submit, walk, state, add } = submitOn(WALLET, { state: `active` }, undefined, false);

        await submit();

        expect(add.mock.calls).toEqual([]);
        expect(pushWalletPolicy.mock.calls).toEqual([]);
        expect(state.error.value).toEqual({
            tone: `warning`,
            title: `Only this sandbox's owner can change its wallet's spending caps: the wallet that pays is theirs.`,
        });
        expect(walk.leaveTile.mock.calls).toEqual([]);
    });

    it(`leaves a member's save of any other tile alone`, async () => {
        const { submit, add, form, state, failure } = submitOn(SSH, { state: `active` }, undefined, false);
        Object.assign(form.values, { host: `ops.acme.dev`, user: `ada`, auth: `key`, privateKey: `KEY` });

        await submit();

        expect([add.mock.calls.length, state.error.value, failure.value]).toEqual([1, null, undefined]);
    });
});

describe(`GPU host preflight before saving`, () => {
    it(`refuses a missing GPU before Add and records why the capability was blocked`, async () => {
        const preflight = jest.fn(async () => ({ checked: true, ok: false, message: `host GPU driver missing` }));
        const capture = jest.fn();
        const form = submitOn(catalogEntry(`docker`), { state: `active` }, undefined, true, { preflight, capture, hosted: ref(false) });
        form.form.values[`gpu`] = `on`;
        await form.submit();
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(form.add).toHaveBeenCalledTimes(0);
        expect(capture).toHaveBeenCalledWith(`gpu_capability_blocked`, { hosted: false });
        expect(form.failure.value).toEqual({ tone: `danger`, title: `Could not add the connection.`, detail: `host GPU driver missing` });
    });
    it(`saves when the host could not be asked, leaving the GPU to the launch's own preflight`, async () => {
        const preflight = jest.fn(async () => ({ checked: false, ok: false, message: `not connected as a device` }));
        const capture = jest.fn();
        const form = submitOn(catalogEntry(`docker`), { state: `active` }, undefined, true, { preflight, capture });
        form.form.values[`gpu`] = `on`;
        await form.submit();
        expect([form.add.mock.calls.length, capture.mock.calls.length, form.failure.value]).toEqual([1, 0, undefined]);
    });
    it(`saves only after the host proves GPU access`, async () => {
        const preflight = jest.fn(async () => ({ checked: true, ok: true, message: `GPU answers` }));
        const capture = jest.fn();
        const form = submitOn(catalogEntry(`docker`), { state: `active` }, undefined, true, { preflight, capture });
        form.form.values[`gpu`] = `on`;
        await form.submit();
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(form.add).toHaveBeenCalledTimes(1);
        expect(capture).toHaveBeenCalledTimes(0);
    });
});
