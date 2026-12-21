import "@intentic/testing/dom";
import { RunnableProvidersSchema } from "@intentic/sandbox-contract/contracts/providers.contract";
import { TrialStatusSchema } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// What a catalog read does to the chats already open on that provider. A routed channel de-lists a model for as long as
// it is out of capacity or quota for it, so "not in this list" is a state that ends, and the pick it moves a chat off
// is the user's.

// The catalog reads are the whole subject: the providers this box adds, each provider's and endpoint's catalog, and the
// trial allowance that rides the same load. Any other daemon call throws naming its procedure.
const providersList = jest.fn();
const providerModels = jest.fn();
const endpointModels = jest.fn();
const trial = jest.fn();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({ providers: { list: providersList, models: providerModels }, endpoints: { models: endpointModels, trial } }),
}));

const { loadActiveProviderModels, loadRunnableProviders, loadProviderModels, pollWhileRunning, readOrKeep } = await import("./useChat-catalog");
const { NATIVE_PROVIDERS } = await import("@intentic/sandbox-contract/models/provider-specs");
const { acpProviders, endpointProviders, endpointsLoaded, nativeReady } = await import("../../providers/providerCatalog");
const { conversations, setConversations } = await import("../tabs/useChat-tabs");
const { advertisedLoops, offeredLoops } = await import("../../providers/offeredLoops");
const { Conversation } = await import("../session/conversation");

const OPUS = `claude-opus-4-6-thinking`;
const PRO_LOW = `gemini-3.1-pro-low`;

// A catalog answer, a provider's or an endpoint's alike: rows plus the id an unpinned turn opens on.
const serves = (ids: readonly string[]): void => {
    const catalog = { models: ids.map((id) => ({ id, label: id })), default: ids[0] };
    providerModels.mockResolvedValue(catalog);
    endpointModels.mockResolvedValue(catalog);
};

const chatOn = (provider: "gemini" | "claude", model: string): InstanceType<typeof Conversation> => {
    const chat = new Conversation(`c-${provider}`);
    chat.selection.apply({ kind: `selectModel`, pick: { provider, value: model } });
    return chat;
};

beforeEach(() => {
    for (const read of [providersList, providerModels, endpointModels, trial]) {
        read.mockReset();
    }
    endpointsLoaded.value = false;
    acpProviders.value = [];
    endpointProviders.value = [];
    nativeReady.value = [];
});

// No trial here, which is what most sandboxes answer.
const NO_TRIAL = TrialStatusSchema.parse({ available: false, allowance: 0, used: 0, remaining: 0, health: `unknown` });

// The daemon's `providers.list` answer, and the trial allowance read that rides on the same load.
const answers = (providers: unknown): void => {
    providersList.mockResolvedValue(providers);
    trial.mockResolvedValue(NO_TRIAL);
};

const refuses = (status: number): void => {
    providersList.mockRejectedValue(new SandboxHttpError(status, `refused`));
    trial.mockResolvedValue(NO_TRIAL);
};

// A body this build can't read, as the typed client throws it: its own parse of the answer, refused.
const unreadable = (body: unknown): void => {
    providersList.mockRejectedValue(RunnableProvidersSchema.safeParse(body).error);
    trial.mockResolvedValue(NO_TRIAL);
};

test(`takes the providers this box adds from the daemon's own answer`, async () => {
    serves([OPUS]);
    answers({
        native: [`claude`],
        agents: [{ id: `goose`, label: `Goose` }],
        endpoints: [{ id: `endpoint/trial`, label: `Free trial`, kind: `endpoint` }],
    });

    await loadRunnableProviders().settled;

    expect(acpProviders.value).toEqual([{ id: `goose`, label: `Goose` }]);
    expect(endpointProviders.value).toEqual([{ id: `endpoint/trial`, label: `Free trial`, kind: `endpoint` }]);
    // The half a reader who cannot open /accounts has instead: which of the fixed native list can actually run.
    expect(nativeReady.value).toEqual([`claude`]);
    // An endpoint's catalog is its own route, addressed by the capability behind the `endpoint/` prefix.
    expect(endpointModels).toHaveBeenCalledWith({ id: `trial` });
    expect(endpointsLoaded.value).toBe(true);
});

// The race a new sandbox met (PostHog, 2026-11-06..10: every new account's first chat opened on "Claude Code, not
// connected"): the daemon's boot probe of the platform's trial had not landed when the list was read, so the trial was
// missing from it, and the allowance read just after re-probed and found it. Without a second look the trial was
// "available" with no endpoint to run on, and nothing could send until the picker was opened and read the list again.
test(`reads the list again when the allowance read finds a trial the list was read without`, async () => {
    serves([`auto`]);
    const trialEndpoint = { id: `endpoint/free-trial`, label: `Free trial`, kind: `endpoint` } as const;
    providersList.mockResolvedValueOnce({ native: [], agents: [], endpoints: [] }).mockResolvedValue({ native: [], agents: [], endpoints: [trialEndpoint] });
    trial.mockResolvedValue(TrialStatusSchema.parse({ available: true, allowance: 12, used: 0, remaining: 12, health: `healthy` }));

    await loadRunnableProviders().settled;

    expect(endpointProviders.value).toEqual([trialEndpoint]);
    expect(endpointModels).toHaveBeenCalledWith({ id: `free-trial` });
    expect(endpointsLoaded.value).toBe(true);
});

// A sandbox with no trial, or one the list already names, is read once.
test(`reads the list once where the allowance agrees with it`, async () => {
    serves([`auto`]);
    answers({ native: [], agents: [], endpoints: [] });

    await loadRunnableProviders().settled;

    expect(providersList).toHaveBeenCalledTimes(1);
});

// The loops a chat may name are the daemon's to say; an older one says nothing, and the editor keeps to what every daemon ran.
test(`keeps the loops the daemon advertised, and none from a daemon older than the field`, async () => {
    serves([OPUS]);
    answers({ native: [`claude`], agents: [], endpoints: [], loops: { codex: [`codex`, `claude-code`, `opencode`] } });
    await loadRunnableProviders().settled;
    expect(offeredLoops(`codex`)).toEqual([`codex`, `claude-code`, `opencode`]);

    answers({ native: [`claude`], agents: [], endpoints: [] });
    await loadRunnableProviders().settled;
    expect(advertisedLoops.value).toBeUndefined();
    expect(offeredLoops(`codex`)).toEqual([`codex`, `claude-code`]);
});

// The bug this guards: an invited member whose tier can drive turns but not read the box's connections was left with
// "Checking your AI accounts…" over the composer for as long as the tab stayed open, since the gate waits on this half.
test(`a refused read is an answer, so the account gate stops waiting`, async () => {
    endpointsLoaded.value = false;
    refuses(403);

    await loadRunnableProviders().settled;

    expect(endpointProviders.value).toEqual([]);
    expect(endpointsLoaded.value).toBe(true);
});

test(`a daemon that may yet answer leaves the half unknown for the next reachable load`, async () => {
    refuses(503);
    await loadRunnableProviders().settled;
    expect(endpointsLoaded.value).toBe(false);

    providersList.mockRejectedValue(new Error(`Failed to fetch`));
    await loadRunnableProviders().settled;
    expect(endpointsLoaded.value).toBe(false);
});

// A build whose daemon answers a shape it cannot read is in the same position as one that was refused: retrying reads
// the same body again, and the composer would wait on it forever.
test(`an unreadable answer leaves the lists alone and still resolves the gate`, async () => {
    unreadable({ capabilities: [{ id: `goose`, kind: `agent`, config: {} }] });

    await loadRunnableProviders().settled;

    expect(acpProviders.value).toEqual([]);
    expect(endpointsLoaded.value).toBe(true);
});

test(`moves an open chat off a model the catalog stopped offering, and puts it back when the next read lists it`, async () => {
    const chat = chatOn(`gemini`, OPUS);
    setConversations([chat], chat.conversationId, `catalog-test`);

    serves([PRO_LOW]);
    await loadProviderModels(`gemini`);
    expect(chat.selection.model.value).toBe(PRO_LOW);
    expect(chat.selection.displacedModel.value).toBe(OPUS);

    // The channel is serving it again: the user picked this model once, and nothing since has said otherwise.
    serves([OPUS, PRO_LOW]);
    await loadProviderModels(`gemini`);
    expect(chat.selection.model.value).toBe(OPUS);
    expect(chat.selection.displacedModel.value).toBeUndefined();
});

test(`leaves a chat pinned to a model the catalog still offers exactly where it is`, async () => {
    const chat = chatOn(`gemini`, PRO_LOW);
    setConversations([chat], chat.conversationId, `catalog-test`);

    serves([OPUS, PRO_LOW]);
    await loadProviderModels(`gemini`);

    expect(chat.selection.model.value).toBe(PRO_LOW);
    expect(chat.selection.displacedModel.value).toBeUndefined();
});

// Google's channel listed each thinking level as a model; a chat pinned to one, or to the bare family id, stays on the
// same model from the row the picker lists, the level on the meter.
test(`moves a chat on a folded row onto the row it folds into, at the level its id named`, async () => {
    const level = chatOn(`gemini`, `gemini-4-neon-high`);
    setConversations([level], level.conversationId, `catalog-test`);
    providerModels.mockResolvedValue({
        models: [
            { id: `gemini-4-neon-high`, label: `Gemini 4 Neon (High)`, foldedInto: `gemini-4-neon-xhigh` },
            { id: `gemini-4-neon-xhigh`, label: `Gemini 4 Neon`, efforts: [`low`, `medium`, `high`, `xhigh`] },
        ],
        default: `gemini-4-neon-xhigh`,
    });

    await loadProviderModels(`gemini`);

    expect(level.selection.model.value).toBe(`gemini-4-neon-xhigh`);
    expect(level.selection.effortPick.value).toBe(`high`);
    expect(level.selection.displacedModel.value).toBeUndefined();
});

// A chat opened before Claude's catalog answered was seeded from the remembered pick as stored, or the compile-time
// floor's head, claude-opus-5; the catalog still lists Opus 5 among the older versions, so the chat kept it and every
// chat opened that early ran on it. Resolved again once the catalog answers, unless someone named the model.
test(`resolves a chat seeded before its catalog answered, and leaves one whose model was named`, async () => {
    const { turnDefaults } = await import("../run/turnDefaults");
    turnDefaults.provider.value = `claude`;
    turnDefaults.models.value = { ...turnDefaults.models.value, claude: `claude-opus-5` };
    const seeded = new Conversation(`c-seeded`);
    const named = chatOn(`claude`, `claude-opus-5`);
    // Named, so the strip keeps it beside the untouched draft rather than sweeping one of two blanks.
    named.title.value = `Named`;
    expect(seeded.selection.model.value).toBe(`claude-opus-5`);
    setConversations([seeded, named], seeded.conversationId, `catalog-test`);

    serves([`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-opus-5`]);
    await loadProviderModels(`claude`);

    expect(seeded.selection.model.value).toBe(`claude-opus-5-5`);
    expect(seeded.selection.displacedModel.value).toBeUndefined();
    expect(named.selection.model.value).toBe(`claude-opus-5`);
    expect(conversations.value).toEqual([seeded, named]);
});

// The seam a reachable daemon runs (loadAccountStatus) used to warm the whole native list here, so a first paint asked
// one request per provider for catalogs nothing was drawing, ahead of the reads the screen was waiting on.
test(`the reachable seam reads the open chat's catalog, and no other provider's`, async () => {
    const open = chatOn(`gemini`, PRO_LOW);
    setConversations([open], open.conversationId, `catalog-test`);
    serves([PRO_LOW]);

    await loadActiveProviderModels();

    expect(NATIVE_PROVIDERS.length, `with one native provider this pins nothing`).toBeGreaterThan(1);
    expect(providerModels).toHaveBeenCalledTimes(1);
    expect(providerModels).toHaveBeenCalledWith({ provider: open.selection.provider.value });
    expect(endpointModels).not.toHaveBeenCalled();
});

test(`reads one provider's catalog against that provider's chats only`, async () => {
    const elsewhere = chatOn(`claude`, `claude-opus-5`);
    setConversations([elsewhere], elsewhere.conversationId, `catalog-test`);

    // Ids from another provider's list say nothing about this chat's pin.
    serves([PRO_LOW]);
    await loadProviderModels(`gemini`);

    expect(elsewhere.selection.model.value).toBe(`claude-opus-5`);
    expect(elsewhere.selection.displacedModel.value).toBeUndefined();
});

// A read that fails keeps what was shown; an answer the app then mishandles is a bug, and must not pass for the former.
test(`forgives a failed read by keeping the last value, and never forgives the apply after it`, async () => {
    const applied: string[] = [];
    await readOrKeep(Promise.reject(new TypeError(`Failed to fetch`)), (body: string) => applied.push(body));
    expect(applied).toEqual([]);

    await readOrKeep(Promise.resolve(`answer`), (body) => applied.push(body));
    expect(applied).toEqual([`answer`]);

    await expect(
        readOrKeep(Promise.resolve(`answer`), () => {
            throw new TypeError(`body.commands is undefined`);
        }),
    ).rejects.toThrow(`body.commands is undefined`);
});

// A trial turn's count moves with every step, and the strip says when it runs out under a running task (and that the
// task finishes on the platform's grace) only if the count is read while the turn runs, not just after it.
describe(`the trial count while a turn runs`, () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it(`is re-read on a slow beat while the turn runs, and not once it stops`, () => {
        jest.useFakeTimers();
        const load = jest.fn(async () => undefined);
        const running = pollWhileRunning(load, 15_000);

        running(true);
        jest.advanceTimersByTime(45_000);
        expect(load).toHaveBeenCalledTimes(3);

        running(false);
        jest.advanceTimersByTime(60_000);
        expect(load).toHaveBeenCalledTimes(3);
    });

    it(`keeps one beat when the run is said to start twice`, () => {
        jest.useFakeTimers();
        const load = jest.fn(async () => undefined);
        const running = pollWhileRunning(load, 15_000);

        running(true);
        running(true);
        jest.advanceTimersByTime(15_000);
        expect(load).toHaveBeenCalledTimes(1);
        running(false);
    });
});
