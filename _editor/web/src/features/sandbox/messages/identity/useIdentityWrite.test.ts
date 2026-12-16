import type { S2sRecoveryMinted } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { MESSAGES_API, type MessagesApi } from "../../../../models/messages/messagesApi";
import { inSetup, provided } from "../../../../testing/inSetup";
import { forgetOperations, operationsUnder } from "../../../../workbench/operations/operations";
import { useRecovery } from "./useIdentityWrite";

afterEach(forgetOperations);

it(`delivers a new key after reopening Settings without putting its secret in the shared operation`, async () => {
    const reply = Promise.withResolvers<S2sRecoveryMinted>();
    const api = unstubbed<MessagesApi>(`messages`, { mintRecovery: () => reply.promise });
    const pane = () => inSetup(useRecovery, { provides: [provided(MESSAGES_API, api)] });
    const first = pane();
    const making = first.result.mint();
    first.stop();
    const back = pane();
    expect(back.result.busy.value).toBe(`mint`);
    expect(await back.result.mint()).toBe(false);
    reply.resolve({ secret: `test-secret`, fingerprint: `test-fingerprint` });
    await making;
    expect(back.result.minted.value?.secret).toBe(`test-secret`);
    expect(JSON.stringify(operationsUnder(`messages/identity`))).not.toContain(`test-secret`);
    back.result.minted.value = undefined;
    back.stop();
});
