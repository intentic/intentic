// A NEW EXTENSION RUNS EVEN WHEN NOBODY WAITED FOR IT. The host reload that makes a just-written extension run used to
// ride the dialog's `created` emit after the creation's await, and Vue drops an unmounted component's emit: closing the
// Extensions section (or the dialog) while the directory was being written left the extension written but never loaded.
// The reload is now the creation's own last step, so it happens with the view gone.
import { forgetOperations, operationAt } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { inSetup, provided } from "../../../testing/inSetup";
import { CREATION_SEAMS, type CreatedExtension, useExtensionCreation } from "./extensionCreation";
import { SECTION } from "./extensionWork";

const made: CreatedExtension = { id: `workspace.notes`, dir: `/workspace/extensions/notes` };

afterEach(() => {
    forgetOperations();
    useNotifications().dismissReceipt();
});

it(`reloads the extension host as part of the creation, after the view that pressed Create is gone`, async () => {
    let written: (() => void) | undefined;
    const create = jest.fn(
        () =>
            new Promise<CreatedExtension>((resolve) => {
                written = () => resolve(made);
            }),
    );
    const reload = jest.fn(() => Promise.resolve());
    const startAgent = jest.fn();
    const dialog = inSetup(() => useExtensionCreation(create), { provides: [provided(CREATION_SEAMS, { reload, startAgent })] });

    const picked = { provider: `codex`, model: `gpt-5`, label: `GPT-5` };
    const ended = dialog.result.start(`workspace`, `notes`, `show what shipped`, picked);
    // The section closes while the directory is still being written.
    dialog.stop();
    expect(operationAt(`${SECTION}/create`)?.state).toBe(`running`);
    expect(reload).not.toHaveBeenCalled();

    written?.();
    const run = await ended;
    expect(run?.state).toBe(`done`);
    expect(create).toHaveBeenCalledWith(`workspace`, `notes`);
    // On the model the Create button said.
    expect(startAgent.mock.calls).toEqual([[expect.stringContaining(`show what shipped`), picked]]);
    expect(reload).toHaveBeenCalledTimes(1);
});

it(`refuses a second Create while the first is still writing`, async () => {
    let written: (() => void) | undefined;
    const create = jest.fn(
        () =>
            new Promise<CreatedExtension>((resolve) => {
                written = () => resolve(made);
            }),
    );
    const seams = { reload: () => Promise.resolve(), startAgent: () => undefined };
    const first = inSetup(() => useExtensionCreation(create), { provides: [provided(CREATION_SEAMS, seams)] });
    const second = inSetup(() => useExtensionCreation(create), { provides: [provided(CREATION_SEAMS, seams)] });

    const pressed = first.result.start(`workspace`, `notes`, ``);
    expect(await second.result.start(`workspace`, `notes`, ``)).toBeUndefined();
    written?.();
    expect((await pressed)?.state).toBe(`done`);
    expect(create).toHaveBeenCalledTimes(1);
    first.stop();
    second.stop();
});
