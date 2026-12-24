import { flattenQuery, mergeQuery } from "@intentic/extension-api";

// The rules behind api.route, a pure function in @intentic/extension-api exercised here where the router lives.

test(`flattenQuery takes a repeated key's first value, and reads a valueless key as empty rather than absent`, () => {
    expect(flattenQuery({ doc: [`_deploy/graph`, `_editor/web`], repo: `intentic`, draft: null, open: [null] })).toEqual({
        doc: `_deploy/graph`,
        repo: `intentic`,
        draft: ``,
        open: ``,
    });
});

test(`mergeQuery sets and removes the keys its patch names, and leaves every other key and the query it was given alone`, () => {
    const current = { repo: `a`, doc: `x`, keep: [`1`, `2`] };
    expect(mergeQuery(current, { repo: `b`, doc: undefined, view: `list` })).toEqual({ repo: `b`, keep: `1`, view: `list` });
    expect(current).toEqual({ repo: `a`, doc: `x`, keep: [`1`, `2`] });
});
