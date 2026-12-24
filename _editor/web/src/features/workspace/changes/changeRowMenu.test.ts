import type { MenuItem } from "primevue/menuitem";
import { type ChangeRowMenuInput, type ChangeRowVerbs, changeRowMenuItems } from "./changeRowMenu";


const verbs = (): ChangeRowVerbs => ({
    openChanges: jest.fn(),
    openFile: jest.fn(),
    reveal: jest.fn(),
    stage: jest.fn(),
    discard: jest.fn(),
    copyPath: jest.fn(),
    copyRepoPath: jest.fn(),
});

const input = (over: Partial<ChangeRowMenuInput> = {}): ChangeRowMenuInput => ({
    multi: false,
    paths: 1,
    sameSide: 1,
    indexVerb: `Stage`,
    indexIcon: `plus`,
    deleted: false,
    nested: true,
    busy: false,
    verbs: verbs(),
    ...over,
});

const labels = (items: readonly MenuItem[]): string[] => items.map((item) => (item.separator === true ? `—` : String(item.label)));

it(`disables the git verbs while one is running, but never the copies`, () => {
    const items = changeRowMenuItems(input({ busy: true }));
    const disabled = items.filter((item) => item.disabled === true).map((item) => item.label);
    expect(disabled).toEqual([`Stage`, `Discard Changes`]);
});

// GitHub issue #69: an embedded repository's gitlink row, whose edits no discard reaches, offers the way out instead.
it(`offers a lone embedded repository's row Stop Tracking in place of Discard, and a selection never`, () => {
    const stopTracking = jest.fn();
    const one = changeRowMenuItems(input({ verbs: { ...verbs(), stopTracking } }));
    expect(labels(one)).toContain(`Stop Tracking`);
    expect(labels(one)).not.toContain(`Discard Changes`);
    const item = one.find((candidate) => candidate.label === `Stop Tracking`);
    item?.command?.({ originalEvent: new Event(`click`), item });
    expect(stopTracking).toHaveBeenCalledTimes(1);
    const many = labels(changeRowMenuItems(input({ multi: true, verbs: { ...verbs(), stopTracking } })));
    expect(many).not.toContain(`Stop Tracking`);
    expect(many.some((label) => label.startsWith(`Discard Changes`))).toBe(true);
});
