import type { RemoteRef, RemoteRefs } from "@intentic/sandbox-contract/schemas/git/remote-refs";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { initialChoice, refGroups, versionReadToken } from "./refs";

// The version picker's ordering and its opening selection: what a repository offers, turned into the list a person
// reads and the one row that starts selected.

const sha = (seed: string): string => seed.repeat(40).slice(0, 40);

const branch = (name: string): RemoteRef => ({ name, kind: `branch`, sha: sha(name.slice(0, 1)) });
const tag = (name: string): RemoteRef => ({ name, kind: `tag`, sha: sha(name.replace(/\D/gu, `1`).slice(0, 1)) });

const repo = (defaultBranch: string | undefined, ...refs: RemoteRef[]): RemoteRefs => ({
    ...(defaultBranch === undefined ? {} : { defaultBranch }),
    refs,
});

const labels = (refs: RemoteRefs, group: string): readonly string[] =>
    refGroups(refs)
        .find((candidate) => candidate.label === group)
        ?.options.map((option) => option.label) ?? [];

describe(`refGroups`, () => {
    test(`orders releases as versions, not as text`, () => {
        const refs = repo(`main`, tag(`v2.0.0`), tag(`v10.0.0`), tag(`v9.1.0`), branch(`main`));
        expect(labels(refs, `Releases`)).toEqual([`v10.0.0`, `v9.1.0`, `v2.0.0`]);
    });

    test(`prereleases order by semver, so rc.10 follows rc.9`, () => {
        const refs = repo(`main`, tag(`v1.2.0-rc.9`), tag(`v1.2.0-rc.10`));
        expect(labels(refs, `Releases`)).toEqual([`v1.2.0-rc.10`, `v1.2.0-rc.9`]);
    });

    test(`the default branch leads the branches and says so`, () => {
        const refs = repo(`develop`, branch(`alpha`), branch(`develop`), branch(`zeta`));
        expect(labels(refs, `Branches`)).toEqual([`develop`, `alpha`, `zeta`]);
        const first = refGroups(refs).find((group) => group.label === `Branches`)?.options[0];
        expect(first?.description).toContain(`default`);
    });
});

describe(`initialChoice`, () => {
    test(`an empty box lands on the default branch, which is what pointing at a repository means`, () => {
        const refs = repo(`main`, tag(`v1.0.0`), branch(`main`), branch(`next`));
        expect(initialChoice(refs, ``)).toEqual({ kind: `ref`, ref: branch(`main`) });
    });

    test(`a pinned commit no branch or tag names is kept, never quietly moved to the newest one`, () => {
        const refs = repo(`main`, branch(`main`));
        expect(initialChoice(refs, sha(`f`))).toEqual({ kind: `manual` });
    });
});

// Editing a private repo's install holds the token's marker, never the token: without it the picker could never list
// that install's versions.
test(`reads versions with the token typed, or the marker for one an edit keeps`, () => {
    expect(versionReadToken({ token: ` ghp_new ` }, new Set([`token`]))).toBe(`ghp_new`);
    expect(versionReadToken({ token: `` }, new Set([`token`]))).toBe(VAULTED);
    expect(versionReadToken({ token: `` }, new Set())).toBe(``);
    expect(versionReadToken({}, new Set())).toBe(``);
});
