import { phoneRowActions, type PhoneRowInput } from "./phoneRowActions";

const nothing = (): void => undefined;
const input = (more: Partial<PhoneRowInput> = {}): PhoneRowInput => ({
    index: { label: `Stage`, icon: `plus`, run: nothing },
    deleted: false,
    busy: false,
    verbs: { openFile: nothing, copyPath: nothing, ask: nothing, discard: nothing },
    ...more,
});
const ids = (given: PhoneRowInput): string[] => phoneRowActions(given).map(({ id }) => id);

it(`ends with Discard, the one marked as dangerous`, () => {
    expect(ids(input())).toEqual([`index`, `openFile`, `ask`, `copyPath`, `discard`]);
    expect(phoneRowActions(input()).flatMap(({ id, danger }) => (danger === true ? [id] : []))).toEqual([`discard`]);
});

it(`offers a deleted file no opening, and a reader who may only read nothing that writes`, () => {
    expect(ids(input({ deleted: true }))).toEqual([`index`, `copyPath`, `discard`]);
    expect(ids(input({ index: undefined, verbs: { openFile: nothing, copyPath: nothing } }))).toEqual([`openFile`, `copyPath`]);
});

it(`holds the git verbs while one is running, never the rest`, () => {
    expect(phoneRowActions(input({ busy: true })).flatMap(({ id, disabled }) => (disabled === true ? [id] : []))).toEqual([`index`, `discard`]);
});
