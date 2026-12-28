import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { boardViewOf, boardViewRoute, filesPlaceOf, filesRoute } from "./deviceLinks";

test("the board's placement face is in the URL, and its computers' face is the bare address every older link names", () => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
    expect(boardViewRoute(`placement`)).toEqual({ path: insidePath(`a1b2c3d4e5f6`, page.devices()), query: { view: `placement` } });
    expect(boardViewRoute(`computers`)).toEqual({ path: insidePath(`a1b2c3d4e5f6`, page.devices()), query: {} });
    expect([boardViewOf(`placement`), boardViewOf(`computers`), boardViewOf(`grid`), boardViewOf(undefined), boardViewOf([`placement`])]).toEqual([
        `placement`,
        `computers`,
        undefined,
        undefined,
        undefined,
    ]);
});

test("a computer's open folder and file are in its address, and read back out of it", () => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
    const place = { connection: `pc::wsl:arch`, folder: `/home/ada/notes & plans`, file: undefined };
    expect(filesRoute(`pc`, place)).toEqual({ path: insidePath(`a1b2c3d4e5f6`, page.devices()), query: { device: `pc`, part: `files`, ...place } });
    expect(filesPlaceOf({ device: `pc`, part: `files`, connection: `pc::wsl:arch`, folder: `/home/ada/notes & plans` })).toEqual(place);
    expect(filesPlaceOf({ device: `pc`, folder: [`/a`, `/b`], file: null })).toEqual({ connection: undefined, folder: undefined, file: undefined });
});
