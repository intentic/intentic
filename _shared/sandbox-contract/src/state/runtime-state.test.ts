import { RUNTIME_DOMAIN_BINDINGS, staleRuntimeQueryKeys } from "./runtime-state.js";

describe(`staleRuntimeQueryKeys`, () => {
    it.each([
        // One sweep can move several domains at once; order follows the table, not the input.
        [`a batch, each key once`, [`ports`, `panels`, `ports`], [[`panels`], [`apps`], [`ports`]]],
        [`a domain this build has never heard of`, [`terminals`, `something-later`], [[`terminals`]]],
        // Distinct from ["git","log"], so the commit log is left alone.
        [`a nested key, whole`, [`landings`], [[`git`, `changes`]]],
    ])(`reads %s`, (_case, domains, keys) => {
        expect(staleRuntimeQueryKeys(domains)).toEqual(keys);
    });
});

it(`declares no domain without keys: one nothing renders has no reason to be pushed`, () => {
    expect(RUNTIME_DOMAIN_BINDINGS.filter((binding) => binding.invalidates.length === 0)).toEqual([]);
});
