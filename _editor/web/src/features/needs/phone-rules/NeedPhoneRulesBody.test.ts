// What an agent asks to change on a phone, a line a rule in the words the phone's page uses, and one press that approves it.
import "@intentic/testing/dom";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { PhoneRulesNeed } from "@intentic/sandbox-contract/schemas/phone-rules";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import NeedPhoneRulesBody from "./NeedPhoneRulesBody.vue";

const SUBJECT: PhoneRulesNeed = {
    kind: `phone-rules`,
    phone: `galaxy`,
    device: `Samsung Galaxy S24`,
    before: [
        { id: `videos`, kind: `limit`, enabled: true, apps: { only: [`com.google.android.youtube`] }, act: `stop`, minutes: 60 },
        { id: `feeds`, kind: `block`, enabled: true, apps: { only: [`com.reddit.frontpage`] }, act: `stop` },
    ],
    rules: [{ id: `videos`, kind: `limit`, enabled: true, apps: { only: [`com.google.android.youtube`] }, act: `stop`, minutes: 90 }],
};
const NEED: Need = {
    id: `need-9`,
    conversationId: `c-1`,
    title: `Change the rules on galaxy`,
    subject: SUBJECT,
    status: `open`,
    createdAt: 1,
    updatedAt: 1,
};

it(`says each rule that would change and approves them with one press`, async () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(NeedPhoneRulesBody, { need: NEED, subject: SUBJECT }) });
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, RouterLinkStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    expect([...el.querySelectorAll(`[data-phone-changes] li`)].map((line) => line.textContent)).toEqual([
        `Changed: YouTube. 1\u00a0h a day, then closed → 1\u00a0h\u00a030\u00a0min a day, then closed`,
        `Removed: Reddit. Always closed`,
    ]);
    expect(el.textContent).toContain(`All rules on Samsung Galaxy S24`);
    const sent = () => queryClient.getMutationCache().getAll().map((mutation) => mutation.state.variables);
    expect(sent()).toEqual([]);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Change the rules`)?.click();
    await nextTick();
    expect(sent()).toEqual([{ id: `need-9`, answer: { kind: `approve` } }]);
    app.unmount();
    el.remove();
});
