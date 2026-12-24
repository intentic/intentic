import { registerDocumentProvider } from "../../../../workbench/views/documentRegistry";
import { rowActionsFor, type RowActionSources } from "../rowActions";

// Composition rule for a tree row's icons: the one place directory-surface extensions, document providers and roles
// meet on the same row.

const sources = (over: Partial<RowActionSources> = {}): RowActionSources => ({
    manageableDirs: new Set<string>(),
    roleDirs: new Map<string, number>(),
    checkDirs: new Map<string, { adopted: boolean; changed: boolean }>(),
    openDirectory: jest.fn(),
    openRoles: jest.fn(),
    openChecks: jest.fn(),
    openDocument: jest.fn(),
    ...over,
});

const disposables: { dispose(): void }[] = [];
const provider = (id: string, at: string, evidence = false) =>
    disposables[
        disposables.push(
            registerDocumentProvider({
                owner: `acme.docs`,
                id,
                label: `Architecture`,
                detect: (path) =>
                    path === at ? { icon: `question-circle`, tooltip: `Open architecture doc`, title: `Architecture`, evidence } : undefined,
                component: () => Promise.resolve({}),
            }),
        ) - 1
    ];

afterEach(() => {
    for (const disposable of disposables.splice(0)) {
        disposable.dispose();
    }
});

it(`lists what a folder is and carries before what can be done to it, standing only what is evidence`, () => {
    provider(`architecture`, `shop`, true);
    provider(`history`, `shop`);
    const source = sources({
        manageableDirs: new Set([`shop`]),
        roleDirs: new Map([[`shop`, 1]]),
        checkDirs: new Map([[`shop`, { adopted: true, changed: false }]]),
        runDirs: new Map([[`shop`, 2]]),
        openRuns: jest.fn(),
    });
    const actions = rowActionsFor(`shop`, source);
    expect(actions.map((action) => [action.id, action.standing])).toEqual([
        [`document:acme.docs:architecture`, true],
        [`document:acme.docs:history`, false],
        [`roles`, true],
        [`checks`, true],
        [`runs`, true],
        [`directory`, false],
    ]);
    for (const action of actions) {
        action.run();
    }
    expect(source.openDocument).toHaveBeenCalledWith(`acme.docs`, `architecture`, `shop`, `Architecture`, `question-circle`);
    for (const open of [source.openRoles, source.openChecks, source.openRuns, source.openDirectory]) {
        expect(open).toHaveBeenCalledWith(`shop`);
    }
    expect(rowActionsFor(`shop/src`, source)).toEqual([]);
    // A maker's row leaves out the developer's affordances.
    expect(rowActionsFor(`shop`, { ...source, plain: true }).map((action) => action.id)).toEqual([
        `document:acme.docs:architecture`,
        `document:acme.docs:history`,
        `directory`,
    ]);
});

it(`drops a provider whose detect throws, keeping the rest of the row`, () => {
    jest.spyOn(console, `error`).mockImplementation(() => {});
    disposables.push(
        registerDocumentProvider({
            owner: `acme.broken`,
            id: `boom`,
            label: `Broken`,
            detect: () => {
                throw new Error(`nope`);
            },
            component: () => Promise.resolve({}),
        }),
    );
    expect(rowActionsFor(`intentic`, sources({ manageableDirs: new Set([`intentic`]) })).map((action) => action.id)).toEqual([`directory`]);
});
