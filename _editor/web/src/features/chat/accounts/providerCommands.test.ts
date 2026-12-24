// ensureProviderCommands: a provider's slash commands as the daemon last recorded them.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const COMPACT = [{ name: `compact`, description: `Summarize the conversation` }];
let answer: typeof COMPACT = [];
const commandReads = jest.fn(async (_input: ProcedureInput<`agent.commands`>) => ({ commands: answer }));
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ agent: { commands: commandReads } }) }));

import { providerCommands } from "../../../models/providers/providerCatalog";
import { ensureProviderCommands } from "../../../models/conversations/accounts/useChat-catalog";

beforeEach(() => {
    commandReads.mockClear();
    resetSandboxScope();
});

// The first read can land before any turn has run, answering empty; the composer asks on every keystroke, so a list
// once read is final.
it(`reads the provider it was given, again while the list is empty, and never once it has one`, async () => {
    answer = [];
    await Promise.all([ensureProviderCommands(`cursor`), ensureProviderCommands(`cursor`)]);
    expect(commandReads.mock.calls).toEqual([[{ agent: `cursor` }]]);

    answer = COMPACT;
    await ensureProviderCommands(`cursor`);
    await ensureProviderCommands(`cursor`);
    expect(commandReads).toHaveBeenCalledTimes(2);
    expect(providerCommands.value[`cursor`]).toEqual(COMPACT);
});

// Applied, it risks an unknown `/name` that discards the rest of the message.
it(`drops an answer that arrives after a sandbox switch`, async () => {
    answer = COMPACT;
    const inFlight = ensureProviderCommands(`claude`);
    resetSandboxScope();
    await inFlight;

    expect(providerCommands.value[`claude`]).toEqual([]);
});
