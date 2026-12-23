import "@intentic/testing/dom";
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import type { CapabilityProbe } from "@intentic/sandbox-contract/schemas/capabilities";
import { resetSandboxScope } from "@intentic/extension-api";
import { effectScope } from "vue";
import { forgetOperations, operationAt } from "../../../workbench/operations/operations";
import { useNeedAnswer } from "../needAnswer";
import { connectNeed, prepareNeedSignIn } from "./needConnection";

const need = { id: `need-google`, title: `Google Workspace` };
const tile: CapabilityCatalogEntry = {
    id: `google`,
    name: need.title,
    category: `communication`,
    description: `Mail, calendar and files`,
    kind: `cli`,
    fields: [
        { key: `access`, label: `Access` },
        { key: `email`, label: `Account` },
        { key: `refreshToken`, label: `Token`, secret: true },
    ],
};
const card = () => {
    const scope = effectScope();
    const view = scope.run(() => useNeedAnswer(need))!;
    const values = { access: `read` };
    const add = jest.fn(async () => {});
    const apply = jest.fn(async () => {});
    const accept = jest.fn(async () => {});
    const finish = prepareNeedSignIn({ tile, title: need.title, name: `my-mail`, values, answer: view.answer, accept, add, apply }, `refreshToken`);
    return { scope, values, finish, accept, add, apply };
};
afterEach(forgetOperations);

it(`accepts, installs and applies the form as pressed after the sign-in card closed`, async () => {
    const press = card();
    press.scope.stop();
    press.values.access = `write`;
    const second = effectScope();
    const back = second.run(() => useNeedAnswer(need))!;
    const saved = press.finish({ refreshToken: `grant-private`, email: `me@example.test` });
    expect(back.busy.value).toBe(true);
    expect(await saved).toBe(true);
    expect(press.accept).toHaveBeenCalledTimes(1);
    expect(press.add).toHaveBeenCalledWith(
        { id: `my-mail`, kind: `cli`, config: { access: `read`, email: `me@example.test`, refreshToken: `grant-private` } },
        expect.any(Function),
    );
    expect(press.apply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(operationAt(`needs/need-google/answer`))).not.toContain(`grant-private`);
    second.stop();
});

it(`does not connect an incomplete grant or deliver credentials to the next sandbox`, async () => {
    const press = card();
    expect(await press.finish({ refreshToken: `grant` })).toBe(false);
    press.scope.stop();
    resetSandboxScope();
    expect(await press.finish({ refreshToken: `grant`, email: `me@example.test` })).toBe(false);
    expect(press.accept).not.toHaveBeenCalled();
});

describe(`asking the service before the need is accepted`, () => {
    const contribution = { kind: `cli`, probe: { url: `https://api.test/me` } } as unknown as CapabilityContribution;
    const pressing = (said: CapabilityProbe) => {
        const scope = effectScope();
        const view = scope.run(() => useNeedAnswer(need))!;
        const doors = { accept: jest.fn(async () => {}), add: jest.fn(async () => {}), apply: jest.fn(async () => {}), ask: jest.fn(async () => said) };
        const values = { access: `read`, email: `me@example.test`, refreshToken: `grant-private` };
        const press = (anyway = false) => connectNeed({ tile, title: need.title, name: `my-mail`, values, answer: view.answer, contribution, anyway, ...doors });
        return { view, doors, press };
    };

    it(`leaves the need open when the service says no, saying whose no it is`, async () => {
        const { view, doors, press } = pressing({ ok: false, checked: true, message: `answered 401` });

        expect(await press()).toBe(false);
        expect([doors.accept.mock.calls.length, doors.add.mock.calls.length]).toEqual([0, 0]);
        expect(view.refused.value).toBe(true);
        expect(view.notice.value).toMatchObject({ tone: `danger`, title: `Couldn't connect to Google Workspace`, detail: `answered 401` });
    });

    it(`connects without asking again once the reader says so`, async () => {
        const { doors, press } = pressing({ ok: false, checked: true, message: `answered 401` });
        await press();

        expect(await press(true)).toBe(true);
        expect([doors.ask.mock.calls.length, doors.accept.mock.calls.length, doors.add.mock.calls.length, doors.apply.mock.calls.length]).toEqual([1, 1, 1, 1]);
    });

    it(`asks, then accepts and connects`, async () => {
        const { doors, press } = pressing({ ok: true, checked: true, message: `ok`, who: `acme` });
        expect(await press()).toBe(true);
        expect([doors.ask.mock.calls.length, doors.accept.mock.calls.length, doors.add.mock.calls.length]).toEqual([1, 1, 1]);
    });
});
