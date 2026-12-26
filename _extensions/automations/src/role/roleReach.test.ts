import type { AutomationTemplate } from "@intentic/sandbox-contract/schemas/automations";
import { ZoneSchema } from "@intentic/sandbox-contract/time";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { computed, nextTick } from "vue";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { useAutomationForm } from "../useAutomationForm";
import { roleReach } from "./roleReach";
import { useRoleDefault } from "./useRoleDefault";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const NO_ACCOUNTS = { kind: `no-accounts` } as const;
const signedIn = { roles: [`marketing`], capabilityKinds: [`cli`, `browser`] };
const senders = (...ids: string[]) => ({ rules: ids.map((actsAs) => ({ actsAs })), others: `ignore` as const });

it.each<[string, Parameters<typeof roleReach>[0], Partial<Parameters<typeof roleReach>[1]>, ReturnType<typeof roleReach>]>([
    [`no role, with accounts it cannot use`, {}, {}, NO_ACCOUNTS],
    [`No accounts by name`, { actsAs: `no-accounts` }, {}, NO_ACCOUNTS],
    [`an identity, whose browser holds accounts`, {}, { capabilityKinds: [`identity`] }, NO_ACCOUNTS],
    [`no account to miss`, {}, { capabilityKinds: [`cli`, `mcp`] }, undefined],
    [`a role that exists`, { actsAs: `marketing` }, {}, undefined],
    [`a built-in, which is never gone`, { actsAs: `full-access`, senders: senders(`full-access`) }, {}, undefined],
    [`a role that is gone`, { actsAs: `reddit-writer` }, {}, { kind: `missing`, ids: [`reddit-writer`] }],
    [`a sender rule's that is gone, over the accounts`, { senders: senders(`ghost`, `marketing`, `ghost`) }, {}, { kind: `missing`, ids: [`ghost`] }],
    [`a role while the list is read`, { actsAs: `reddit-writer` }, { roles: undefined }, undefined],
    [`a gone role on a wake that starts no agent`, { actsAs: `gone`, target: { kind: `conversation`, conversationId: `c1` } }, {}, undefined],
])(`says what a wake is short of: %s`, (_name, automation, facts, reach) => {
    expect(roleReach(automation, { ...signedIn, ...facts })).toEqual(reach);
});

// Full access is a default only where nothing from outside reaches the prompt, and never over a person's own choice.
it(`a new automation's role follows its trigger and check until somebody picks one`, async () => {
    const REVIEW: AutomationTemplate = {
        id: `review`,
        title: `Review`,
        requires: [],
        trigger: { kind: `workspace`, event: `turn.settled` },
        prompt: `Review it.`,
    };
    const { form, touched, markTouched, loadTemplate } = useAutomationForm(
        computed(() => []),
        computed(() => [REVIEW]),
        computed(() => ZoneSchema.parse(`Europe/Warsaw`)),
        computed(() => []),
    );
    useRoleDefault(form, touched);
    const roleOf = async (change: Partial<typeof form>): Promise<string> => {
        Object.assign(form, change);
        await nextTick();
        return form.actsAs;
    };
    expect(await roleOf({})).toBe(`full-access`);
    expect(await roleOf({ kind: `listener` })).toBe(``);
    expect(await roleOf({ kind: `event` })).toBe(``);
    expect(await roleOf({ kind: `once` })).toBe(`full-access`);
    expect(await roleOf({ condition: `guard` })).toBe(``);
    expect(await roleOf({ condition: `url` })).toBe(``);
    loadTemplate(REVIEW);
    expect(await roleOf({})).toBe(`full-access`);

    markTouched(`actsAs`);
    expect(await roleOf({ actsAs: `` })).toBe(``);
    expect(await roleOf({ kind: `schedule` })).toBe(``);
});
