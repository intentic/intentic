import { coreFields } from "@intentic/capability-catalog";
import { hostAccessGroups, mixOf, rootsLine } from "./hostAccess";

/* A computer's switches under the three answers its form draws. */

const words = (mix: ReturnType<typeof mixOf>) => (mix === undefined ? undefined : { kind: mix.kind, labels: mix.fields.map((field) => field.label) });

const group = (key: string, values: Readonly<Record<string, string>>) => {
    const found = hostAccessGroups(coreFields(`device`), values).groups.find((candidate) => candidate.key === key);
    if (found === undefined) {
        throw new Error(`no ${key} group`);
    }
    return found;
};

// A switch added to the catalog without a group would still be drawn, but alone at the foot: this says to place it.
test(`places every switch a computer's card carries under an answer`, () => {
    const { groups, rest } = hostAccessGroups(coreFields(`device`), {});
    expect(rest.map((field) => field.key)).toEqual([]);
    expect(groups.map((candidate) => candidate.key)).toEqual([`agents`, `room`, `people`]);
});

test(`answers all, none or some for a group's switches, a folder list not being one`, () => {
    expect(group(`room`, { hearOutput: `on`, hearMic: `on`, seeCamera: `on` }).answer).toBe(`all`);
    expect(group(`room`, {}).answer).toBe(`none`);
    expect(group(`room`, { hearMic: `on` }).answer).toBe(`some`);
    expect(group(`agents`, {}).switches.map((field) => field.key)).not.toContain(`roots`);
});

test(`says a mix in the fewer words: what is on, or what is off`, () => {
    expect(words(mixOf(group(`room`, { hearMic: `on` }), { hearMic: `on` }))).toEqual({ kind: `only`, labels: [`Hear its microphone`] });
    // A computer set to the old Full control, before deleting, administrator runs and programs joined it.
    const old = { shell: `on`, write: `on`, screen: `on`, control: `on`, sandboxes: `on` };
    expect(words(mixOf(group(`agents`, old), old))).toEqual({
        kind: `allBut`,
        labels: [`Run destructive commands`, `Run commands as administrator`, `Run programs this sandbox sends`],
    });
    expect(mixOf(group(`people`, {}), {})).toBeUndefined();
});

test(`keeps a field no group names, in its own order`, () => {
    const { rest } = hostAccessGroups([{ key: `newSwitch`, label: `New`, boolean: true }, ...coreFields(`device`)], {});
    expect(rest.map((field) => field.key)).toEqual([`newSwitch`]);
});

test(`reads the folder list as one line, and none as the home folder`, () => {
    expect(rootsLine(``)).toBeUndefined();
    expect(rootsLine(` \n `)).toBeUndefined();
    expect(rootsLine(`/home/me/code\r\n\n /srv/data `)).toBe(`/home/me/code, /srv/data`);
});
