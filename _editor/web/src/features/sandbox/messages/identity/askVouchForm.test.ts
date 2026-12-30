// An ask left while it goes out is sent all the same: the words its form keeps for a reader who comes back go with it, so
// coming back is not the same ask a press from being sent to the contact again.
import { type S2sContact, S2sGrantsSchema, type S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { leftOpen, remember } from "@intentic/ui";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { MESSAGES_API, type MessagesApi } from "../../../../models/messages/messagesApi";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";

jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `here`, tier: `owner` })), activeSandboxId: ref(`s1`), reachable: ref(true) }),
}));

const { default: AskVouchForm } = await import("./AskVouchForm.vue");
const { ASK_VOUCH } = await import("../../../../models/messages/attestations");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const ADA: S2sContact = {
    id: `ada`,
    address: `ada.example`,
    name: `Ada`,
    host: `ada.example`,
    domains: [],
    fingerprint: `isk1:a`,
    scope: { kind: `sandbox` },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: 1,
    updatedAt: 1,
};
const mount = mounting();

afterEach(() => {
    mount.unmount();
    forgetOperations();
    queryClient.clear();
    remember(ASK_VOUCH, `draft`, undefined);
});

it.each([
    [`closes when its ask went out`, false],
    [`keeps no words of an ask that went out after it was left`, true],
])(`%s`, async (_, left) => {
    const outcome = Promise.withResolvers<S2sMessageSendOutcome>();
    const askVouch = jest.fn(() => outcome.promise);
    const done = jest.fn();
    remember(ASK_VOUCH, `draft`, { open: true, words: { chosen: `ada`, fields: [], note: `We met in Gdansk` } });
    const el = mount(AskVouchForm, { onDone: done }, {
        provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, { contacts: async () => ({ contacts: [ADA] }), askVouch }))],
        plugins: [(app) => app.use(PrimeVue).use(VueQueryPlugin, { queryClient })],
    });
    await waitFor(() => expect(el.querySelector(`form`)).not.toBeNull());
    el.querySelector(`form`)!.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await nextTick();
    expect(askVouch).toHaveBeenCalledWith({ contact: `ada`, claims: {}, note: `We met in Gdansk` });
    if (left) {
        mount.unmount();
    }
    expect(leftOpen(ASK_VOUCH)).toBe(true);
    outcome.resolve({ state: `queued`, id: `m1`, thread: `t1` });
    await waitFor(() => expect(leftOpen(ASK_VOUCH)).toBe(false));
    expect(done).toHaveBeenCalledTimes(left ? 0 : 1);
});
