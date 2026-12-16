import { clashedFields, rebasedDraft, sameDraft, sameValue } from "../session/rebase.js";

// An open editor's draft follows the stored record wherever the reader has not changed it, and keeps what they changed:
// the write that follows is the store's record with only the reader's changes on it.

interface Draft {
    original: string;
    label: string;
    folders: string[];
    brief: string;
    reach: { capabilities: string[]; secrets: string[] } | `all`;
    pinned?: string | undefined;
}

const stored = (change: Partial<Draft> = {}): Draft => ({
    original: `support`,
    label: `Support`,
    folders: [`web/support`],
    brief: ``,
    reach: { capabilities: [`github`], secrets: [] },
    ...change,
});

test(`a field the reader left as it was follows the store, and one they changed keeps their value`, () => {
    const base = stored();
    const draft = { ...stored(), brief: `Tickets and replies` };

    const moved = rebasedDraft(stored({ folders: [`web/support`, `docs`] }), base, draft);

    expect(moved).toEqual(stored({ folders: [`web/support`, `docs`], brief: `Tickets and replies` }));
});

test(`a field both sides changed stays the reader's`, () => {
    const moved = rebasedDraft(stored({ label: `Help desk` }), stored(), { ...stored(), label: `Customer care` });
    expect(moved.label).toBe(`Customer care`);
});

// A change the reader made and then took back is no change: the field follows the store again.
test(`a field changed and changed back follows the store`, () => {
    const draft = stored();
    draft.folders.push(`docs`);
    draft.folders.pop();
    expect(rebasedDraft(stored({ folders: [`docs`] }), stored(), draft).folders).toEqual([`docs`]);
});

// Lists are compared item by item and records field by field, so a list rebuilt equal, or a record whose keys come in
// another order, is not mistaken for the reader's edit (which would then hold the store's change back).
test(`compares lists and records by what they hold`, () => {
    const draft = { ...stored(), folders: [...stored().folders], reach: { secrets: [], capabilities: [`github`] } };
    const moved = rebasedDraft(stored({ folders: [`docs`], reach: `all` }), stored(), draft);
    expect(moved.folders).toEqual([`docs`]);
    expect(moved.reach).toBe(`all`);

    expect(sameValue([`a`, `b`], [`b`, `a`])).toBe(false);
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameValue({ a: [1] }, { a: [1, 2] })).toBe(false);
});

// A field the store stopped holding goes from an untouched draft; one the reader set stays.
test(`an absent field is one holding nothing`, () => {
    expect(rebasedDraft(stored(), stored({ pinned: `x` }), stored({ pinned: `x` }))).not.toHaveProperty(`pinned`);
    expect(rebasedDraft(stored(), stored(), stored({ pinned: `y` })).pinned).toBe(`y`);
    expect(rebasedDraft(stored({ pinned: `z` }), stored(), stored()).pinned).toBe(`z`);
});

// The draft is edited in place (a role's accounts are pushed and spliced): one sharing a list with the record it now
// stands on would move that record with it, and the next edit would read as untouched.
test(`takes the store's values as copies of its own`, () => {
    const now = stored({ folders: [`docs`] });
    const moved = rebasedDraft(now, stored(), stored());
    moved.folders.push(`web`);

    expect(now.folders).toEqual([`docs`]);
    expect(sameDraft(now, stored({ folders: [`docs`] }))).toBe(true);
    expect(sameDraft(moved, now)).toBe(false);
});

test(`leaves the draft it was handed as it was`, () => {
    const draft = { ...stored(), brief: `Mine` };
    rebasedDraft(stored({ label: `Help desk` }), stored(), draft);
    expect(draft).toEqual({ ...stored(), brief: `Mine` });
});

// The one change worth saying: a field the reader changed that was changed elsewhere too, to something else. One only
// they changed, one only the store moved, and one both moved to the same value say nothing.
test(`names only the fields both sides changed to different values`, () => {
    const draft = { ...stored(), label: `Customer care`, brief: `Mine`, folders: [`docs`] };
    const now = stored({ label: `Help desk`, folders: [`docs`], reach: `all` });

    expect(clashedFields(now, stored(), draft)).toEqual([`label`]);
    expect(clashedFields(stored(), stored(), draft)).toEqual([]);
    expect(clashedFields(now, stored(), stored())).toEqual([]);
});

test(`reads a field one side dropped as changed`, () => {
    expect(clashedFields(stored(), stored({ pinned: `x` }), stored({ pinned: `y` }))).toEqual([`pinned`]);
    expect(clashedFields(stored({ pinned: `z` }), stored({ pinned: `x` }), stored())).toEqual([`pinned`]);
});
