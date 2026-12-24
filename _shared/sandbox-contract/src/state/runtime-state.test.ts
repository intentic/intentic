import { RUNTIME_DOMAIN_BINDINGS, staleRuntimeQueryKeys } from "./runtime-state.js";

describe(`staleRuntimeQueryKeys`, () => {
    it(`maps a pushed domain to the queries it makes stale`, () => {
        expect(staleRuntimeQueryKeys([`terminals`])).toEqual([[`terminals`]]);
    });

    it(`dedupes across a batch, because one sweep can move several domains at once`, () => {
        // ports also invalidates apps: the panel above it turns healthy too. Order follows the table, not the input.
        expect(staleRuntimeQueryKeys([`ports`, `panels`, `ports`])).toEqual([[`panels`], [`apps`], [`ports`]]);
    });

    it(`ignores a domain this build has never heard of`, () => {
        expect(staleRuntimeQueryKeys([`terminals`, `something-later`])).toEqual([[`terminals`]]);
    });

    it(`names a NESTED key whole, so a domain can refresh one family without its siblings`, () => {
        // landings maps to ["git","changes"], distinct from ["git","log"] the commit log uses.
        expect(staleRuntimeQueryKeys([`landings`])).toEqual([[`git`, `changes`]]);
    });

    it(`asks for nothing when nothing matched`, () => {
        expect(staleRuntimeQueryKeys([])).toEqual([]);
    });

    it(`reaches an extension's own key, since the board that renders a run is not core's`, () => {
        // The Pipelines board reads ["ci-runs", <sandbox>]; a prefix is what invalidation matches on.
        expect(staleRuntimeQueryKeys([`ci`])).toEqual([[`ci-runs`]]);
    });

    it(`re-reads the engines card on an install's start and end, its only feed`, () => {
        expect(staleRuntimeQueryKeys([`engines`])).toEqual([[`engines`]]);
    });

    it(`re-reads both Activity reads when the log grows or a gateway's status moves`, () => {
        // The feed is ["activity", <sandbox>] and the status ["activity-status", <sandbox>]: two keys, not one prefix.
        expect(staleRuntimeQueryKeys([`activity`])).toEqual([[`activity`], [`activity-status`]]);
    });

    it(`re-reads the Allowed list and the extensions when a yes is written or taken back, which no file push carries`, () => {
        // An approved workspace extension is one of those yeses, and what it lets run is the extensions list.
        expect(staleRuntimeQueryKeys([`grants`])).toEqual([[`grants`], [`extensions`]]);
    });

    it(`re-reads each paired-machine roster on its own door's push, and the sync state on a device's`, () => {
        // The dialogs and rows that name a machine read one roster each (the editor's PAIRED_* and RUNNERS families), so a
        // socket opening or closing, or a sync key enrolled, moves exactly the keys that show it.
        expect(staleRuntimeQueryKeys([`hosts`])).toEqual([[`capabilities`], [`devices`], [`hosts`], [`sync-health`]]);
        expect(staleRuntimeQueryKeys([`webext`])).toEqual([[`capabilities`], [`webext`]]);
        expect(staleRuntimeQueryKeys([`phones`])).toEqual([[`capabilities`], [`phones`]]);
        expect(staleRuntimeQueryKeys([`runners`])).toEqual([[`runners`]]);
    });

    it(`re-reads every Messages read when a message or a contact moves, since s2s.db is no file a push watches`, () => {
        // The editor's S2S_* families: the threads (and the tab's badge), the open conversation, the outbox, the contacts
        // and the tasks contacts handed over. `s2s-thread` is its own key, not a prefix of `s2s-threads`.
        expect(staleRuntimeQueryKeys([`messages`])).toEqual([[`s2s-threads`], [`s2s-thread`], [`s2s-outbox`], [`s2s-contacts`], [`s2s-tasks`]]);
    });

    it(`re-reads what a page used to ask about on a timer while it waited, each on its own domain`, () => {
        expect(staleRuntimeQueryKeys([`bundles`])).toEqual([[`bundle-exports`]]);
        expect(staleRuntimeQueryKeys([`endpoints`])).toEqual([[`endpoint-tool-calls`]]);
        expect(staleRuntimeQueryKeys([`local-models`])).toEqual([[`local-model-fit`], [`speech-models`]]);
        expect(staleRuntimeQueryKeys([`keyring-needs`])).toEqual([[`secrets-wants`]]);
        expect(staleRuntimeQueryKeys([`directory`])).toEqual([[`s2s-listing`]]);
        expect(staleRuntimeQueryKeys([`sync`])).toEqual([[`sync-health`]]);
        expect(staleRuntimeQueryKeys([`environment`])).toEqual([[`environment`]]);
    });
});

describe(`RUNTIME_DOMAIN_BINDINGS`, () => {
    it(`leaves no domain declaring no keys: a domain nothing renders has no reason to be pushed`, () => {
        expect(RUNTIME_DOMAIN_BINDINGS.filter((binding) => binding.invalidates.length === 0)).toEqual([]);
    });
});
