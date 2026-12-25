import { needsOf, projectPathOf, setupStateOf } from "./projectBuild";

// Fields a state does not have are said as undefined, never carried over from the record.
it(`reads a folder's setup, by the title of each requirement it stopped on`, () => {
    const asked = [{ id: `wsl-features`, title: `Turn on WSL`, problem: `x`, remedy: `y`, action: `fixElevated` }, { title: `no id` }];
    expect(needsOf(asked)).toEqual([`Turn on WSL`]);
    expect(setupStateOf({ state: `waiting`, for: `consent`, requirements: asked })).toEqual({ state: `waiting`, for: `consent`, needs: [`Turn on WSL`] });
    expect(setupStateOf({ state: `failed`, reason: `docker refused` })).toEqual({ state: `failed`, reason: `docker refused` });
    expect(setupStateOf({ state: `interrupted` })).toEqual({ state: `interrupted` });
});

it(`opens a folder's sandbox on the folder, and nowhere without a sandbox to name`, () => {
    expect(projectPathOf({ sandboxId: `a b`, project: `x&y` })).toBe(`/?sandbox=a+b&project=x%26y`);
    expect(projectPathOf({ sandboxId: undefined, project: `x` })).toBeUndefined();
});
