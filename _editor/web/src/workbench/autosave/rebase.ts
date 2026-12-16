// AN OPEN EDITOR'S DRAFT, MOVED ONTO THE RECORD AS IT IS STORED NOW. The roles, areas and person-access editors each take
// a copy of the stored record when they open and save the whole record back from it as they go: the daemon takes these
// records whole (roles.contract.ts and areas.contract.ts upsert the card entire, the roster's POST /members replaces the
// row), with no field-level patch and no revision to check against. A copy taken once and never looked at again wrote
// back, at the next autosave, every field as it stood when the editor opened, so a change made meanwhile by a second
// window, an agent or another manager to a field nobody here touched was silently taken back.
//
// So each editor keeps, beside its draft, the stored record the draft stands on (its `base`, shaped as a draft too), and
// when the store moves, moves the draft with it: a field the draft still holds as the base had it is one this editor has
// not touched, and takes the store's value; a field the reader changed keeps theirs. The write that follows is then the
// store's record with only the reader's changes on it. A field both sides changed stays the reader's: it is the one they
// are looking at, and saving it is what they asked for.

/** What a draft field holds: the plain values a settings form edits (text, switches, lists, small records), never a class. */
export type DraftValue = string | number | boolean | null | undefined | readonly DraftValue[] | DraftFields;
/** A draft, or a record inside one (a role's model pin, a person's reach), read field by field. */
export interface DraftFields {
    readonly [field: string]: DraftValue;
}

const isList = (value: DraftValue): value is readonly DraftValue[] => Array.isArray(value);
const isFields = (value: DraftValue): value is DraftFields => typeof value === `object` && value !== null && !Array.isArray(value);

// SAFETY: every draft these editors keep (RoleDraft, AreaDraft, AccessDraft) is a plain record of plain values: text,
// switches, lists and small records, which is all DraftValue names. Nothing here reads a prototype or calls a method.
const fieldsOf = <Draft extends object>(draft: Draft): DraftFields => draft as DraftFields;

/** Whether two draft values say the same: lists item by item in order, records field by field, an absent field as one holding undefined. */
export const sameValue = (left: DraftValue, right: DraftValue): boolean => {
    if (Object.is(left, right)) {
        return true;
    }
    if (isList(left) || isList(right)) {
        return isList(left) && isList(right) && left.length === right.length && left.every((item, at) => sameValue(item, right[at]));
    }
    if (!isFields(left) || !isFields(right)) {
        return false;
    }
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((field) => sameValue(left[field], right[field]));
};

/** Whether two drafts of one shape say the same, field by field. */
export const sameDraft = <Draft extends object>(left: Draft, right: Draft): boolean => sameValue(fieldsOf(left), fieldsOf(right));

// A value taken from the store into a draft is a copy of its own: drafts edit their lists in place (a role's accounts are
// pushed and spliced), and one sharing a list with the record it was rebased on would move that record with it, after
// which the edit would read as untouched.
const copied = (value: DraftValue): DraftValue => {
    if (isList(value)) {
        return value.map(copied);
    }
    return isFields(value) ? Object.fromEntries(Object.entries(value).map(([field, inner]) => [field, copied(inner)])) : value;
};

/**
 * `draft` moved onto `stored`: each field it still holds as `base` had it follows `stored`, each one changed since keeps
 * the draft's value. `base` is the stored record the draft was taken from, or last moved onto; all three are drafts of one
 * shape. Answers a new draft sharing no list or record with `stored`, so `stored` can be the next `base` as it is.
 */
export const rebasedDraft = <Draft extends object>(stored: Draft, base: Draft, draft: Draft): Draft => {
    const from = fieldsOf(stored);
    const was = fieldsOf(base);
    const now = fieldsOf(draft);
    const fields = new Set([...Object.keys(from), ...Object.keys(was), ...Object.keys(now)]);
    const next = Object.fromEntries(
        [...fields].flatMap((field): [string, DraftValue][] => {
            if (!sameValue(now[field], was[field])) {
                return field in now ? [[field, now[field]]] : [];
            }
            return field in from ? [[field, copied(from[field])]] : [];
        }),
    );
    // SAFETY: built from the fields of three drafts of one shape, each field taken whole from one of them.
    return next as Draft;
};
