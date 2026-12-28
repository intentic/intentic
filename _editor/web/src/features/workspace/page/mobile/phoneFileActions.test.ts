import { phoneFileActions, type PhoneFileVerbs } from "./phoneFileActions";

const nothing = (): void => undefined;
const verbs = (more: Partial<PhoneFileVerbs> = {}): PhoneFileVerbs => ({
    download: nothing,
    rename: nothing,
    copyPath: nothing,
    remove: nothing,
    ...more,
});
const ids = (input: { type?: `file` | `dir`; locked?: boolean; changeable?: boolean; verbs?: PhoneFileVerbs }): string[] =>
    phoneFileActions({
        entry: { type: input.type ?? `file` },
        locked: input.locked ?? false,
        changeable: input.changeable ?? true,
        verbs: input.verbs ?? verbs(),
    }).map((action) => action.id);

it(`leads with what sends the file somewhere and ends with Delete, the one marked as dangerous`, () => {
    const all = verbs({
        ask: nothing,
        send: { label: `Send to…`, run: nothing },
        copyContents: nothing,
        print: nothing,
        asText: nothing,
        showInFolder: nothing,
        extract: nothing,
        comments: { hidden: false, toggle: nothing },
    });
    expect(ids({ verbs: all })).toEqual([
        `ask`,
        `send`,
        `download`,
        `print`,
        `asText`,
        `copyContents`,
        `copyPath`,
        `showInFolder`,
        `comments`,
        `extract`,
        `rename`,
        `delete`,
    ]);
    const actions = phoneFileActions({ entry: { type: `file` }, locked: false, changeable: true, verbs: all });
    expect(actions.filter((action) => action.danger === true).map((action) => action.id)).toEqual([`delete`]);
});

it(`asks an agent about a file, never about a folder`, () => {
    expect(ids({ verbs: verbs({ ask: nothing }) })).toContain(`ask`);
    expect(ids({ type: `dir`, verbs: verbs({ ask: nothing }) })).not.toContain(`ask`);
});

it(`leaves out what would be refused: any change where nothing may be changed, everything but the path where it is kept private`, () => {
    const reading = verbs({ send: { label: `Send to…`, run: nothing }, extract: nothing, showInFolder: nothing });
    expect(ids({ changeable: false, verbs: reading })).toEqual([`send`, `download`, `copyPath`, `showInFolder`]);
    expect(ids({ locked: true, verbs: reading })).toEqual([`showInFolder`, `copyPath`]);
});

it(`says what pressing it will do to the comments`, () => {
    const label = (hidden: boolean): string | undefined =>
        phoneFileActions({ entry: { type: `file` }, locked: false, changeable: true, verbs: verbs({ comments: { hidden, toggle: nothing } }) }).find(
            (action) => action.id === `comments`,
        )?.label;
    expect(label(true)).not.toBe(label(false));
});
