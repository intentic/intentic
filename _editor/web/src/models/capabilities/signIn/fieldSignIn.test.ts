import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { stashedMarker } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceSignInWait } from "@intentic/sandbox-contract/schemas/device-sign-in";
import type { McpSignInWait } from "@intentic/sandbox-contract/schemas/mcp-sign-in";
import { reactive } from "vue";
import { inSetup } from "../../../testing/inSetup";
import type { FormValues } from "../form";
import { forgetAfterSave, googleField, mcpField, mcpSignInFor, microsoftField, restoreSignIns, signInForm } from "./fieldSignIn";

const popup = () => ({ location: { href: `` }, close: jest.fn() });
const left = () => undefined;
afterEach(() => resetSandboxScope());

test(`closing an MCP card keeps the popup and one wait, and only its connection gets the completed marker`, async () => {
    const form = signInForm(`custom`, `linear`);
    const url = `https://mcp.linear.app/mcp`;
    const window = popup();
    const answer = Promise.withResolvers<McpSignInWait>();
    const calls = {
        start: async () => ({ flow: `f`, authorizeUrl: `https://a/authorize`, redirectUri: `https://sbx/cb`, server: `Linear` }),
        wait: jest.fn(() => answer.promise),
    };
    const open = (values: FormValues) => inSetup(() => mcpField.use({ form, field: `token` }, values, left, calls, () => window));
    const first = open({ url });
    const running = first.result.begin({ url });
    first.stop();
    await Promise.resolve();
    expect(window.location.href).toBe(`https://a/authorize`);
    expect(window.close).not.toHaveBeenCalled();
    const values = reactive<FormValues>({});
    restoreSignIns(signInForm(`custom`, `other`), values);
    expect(values).toEqual({});
    restoreSignIns(form, values);
    expect(values).toEqual({ url });
    expect(mcpSignInFor(form, url)).toBe(true);
    const second = open(values);
    expect(second.result.phase.value).toBe(`waiting`);
    await second.result.begin({ url });
    second.stop();
    answer.resolve({ state: `done`, token: `a-token`, server: `Linear` });
    await running;
    expect(calls.wait).toHaveBeenCalledTimes(1);
    const reopened = open(values);
    expect(values[`token`]).toBe(stashedMarker(`a-token`));
    expect(reopened.result.fresh.value?.server).toBe(`Linear`);
    forgetAfterSave(form)();
    expect(values[`token`]).toBe(``);
    reopened.stop();
});

test(`a Microsoft device code outlives its row and the binding uses the answers from the press`, async () => {
    const answer = Promise.withResolvers<DeviceSignInWait>();
    const calls = {
        start: async () => ({ flow: `f`, userCode: `CODE`, verificationUri: `https://login.microsoft.com/device`, expiresIn: 900 }),
        wait: jest.fn(() => answer.promise),
    };
    const form = signInForm(`office`);
    const subject = { form, field: `refreshToken`, publicFields: [`tenantId`] };
    const values = reactive({ tenantId: `t`, password: `do not copy` });
    const first = inSetup(() => microsoftField.use(subject, values, left, calls));
    const running = first.result.begin({ id: `office`, kind: `cli`, config: { provider: `microsoft365`, tenantId: `t` } });
    first.stop();
    await Promise.resolve();
    const next = reactive<FormValues>({});
    restoreSignIns(form, next);
    expect(next).toEqual({ tenantId: `t` });
    const returned = inSetup(() => microsoftField.use(subject, next, left, calls));
    expect(returned.result.phase.value).toMatchObject({ kind: `waiting`, code: `CODE` });
    next[`tenantId`] = `different`;
    answer.resolve({ state: `done`, token: `grant`, who: `Reader`, granted: [`Mail.Read`], bound: [`tenantId`] });
    await running;
    expect(returned.result.answers.value).toEqual({ tenantId: `t` });
    expect(next[`refreshToken`]).toBe(stashedMarker(`grant`));
    returned.stop();
});

test(`a Google callback finishes once after the need closes, and a successful hand-off spends the grant`, async () => {
    const opened = popup();
    const form = signInForm(`google`, undefined, `need`);
    const land = jest.fn(async (_patch: FormValues) => true);
    const signIn = { need: `need`, prepare: jest.fn(() => land) };
    const subject = { form, field: `refreshToken`, signIn };
    const started = Promise.withResolvers<string>();
    const finish = jest.fn(async () => ({ email: `reader@example.com`, refreshToken: `fresh`, scopes: [] }));
    const calls = {
        begin: async ({ state }: { state: string }) => {
            started.resolve(state);
            return { url: `https://accounts.google.com` };
        },
        finish,
    };
    const open = () => inSetup(() => googleField.use(subject, {}, left, calls, () => opened));
    const first = open();
    const running = first.result.begin({ access: `read`, email: `` });
    expect(signIn.prepare).toHaveBeenCalledTimes(1);
    first.stop();
    const state = await started.promise;
    await Promise.resolve();
    const answer = (value: string) =>
        window.dispatchEvent(
            new window.MessageEvent(`message`, {
                origin: window.location.origin,
                data: { state: value, code: `answer` },
            }),
        );
    answer(`unrelated`);
    answer(state);
    answer(state);
    await running;
    expect(finish).toHaveBeenCalledTimes(1);
    expect(land).toHaveBeenCalledTimes(1);
    expect(land).toHaveBeenCalledWith({ refreshToken: `fresh`, email: `reader@example.com` });
    const returned = open();
    expect(returned.result.fresh.value).toBeUndefined();
    returned.stop();
});

test.each([`cancel`, `switch`])(`a late approval after %s cannot complete the need`, async (how) => {
    const answer = Promise.withResolvers<McpSignInWait>();
    const land = jest.fn();
    const signIn = { need: `n`, prepare: () => land };
    const form = signInForm(`custom`, undefined, signIn.need);
    const calls = {
        start: async () => ({ flow: `f`, authorizeUrl: `https://a/authorize`, redirectUri: `https://sbx/cb`, server: `Linear` }),
        wait: () => answer.promise,
    };
    const first = inSetup(() => mcpField.use({ form, signIn, field: `token` }, {}, left, calls, popup));
    const running = first.result.begin({ url: `https://server.example/mcp` });
    await Promise.resolve();
    if (how === `cancel`) {
        first.result.cancel();
    } else {
        resetSandboxScope();
    }
    answer.resolve({ state: `done`, token: `unused`, server: `Linear` });
    await running;
    expect(land).not.toHaveBeenCalled();
    first.stop();
});
