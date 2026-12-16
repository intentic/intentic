import "@intentic/testing/dom";
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { resetSandboxScope } from "@intentic/extension-api";
import { effectScope } from "vue";
import { forgetOperations, operationAt } from "../../../workbench/operations/operations";
import { useNeedAnswer } from "../needAnswer";
import { prepareNeedSignIn } from "./needConnection";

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
