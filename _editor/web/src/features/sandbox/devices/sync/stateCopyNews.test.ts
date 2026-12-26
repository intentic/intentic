import { type DeviceFolderRow, stateCopyNews } from "@intentic/ui/device";

// The copy of a sandbox's conversations and settings is somebody's choice, so a folder without one has nothing to say:
// the line is for a copy that was asked for and did not finish, and for nothing else.

const synced = (overrides: Partial<Pick<DeviceFolderRow, `stateCopy` | `remoteDir`>> = {}): DeviceFolderRow => ({
    sandboxId: `sandbox-82789f4106b4`,
    mode: `sync`,
    localDir: `/home/ada/code/my-app`,
    mutagenStatus: `watching`,
    ...overrides,
});

describe(`stateCopyNews`, () => {
    it(`says nothing about a folder whose copy nobody turned on`, () => {
        expect(stateCopyNews(synced())).toBeUndefined();
        expect(stateCopyNews(synced({ stateCopy: { wanted: false } }))).toBeUndefined();
        // What a copy failed on before it was turned off is no news once it is.
        expect(stateCopyNews(synced({ stateCopy: { wanted: false, failure: `no space left on device` } }))).toBeUndefined();
        expect(stateCopyNews(undefined)).toBeUndefined();
    });

    it(`says nothing about a copy that goes well, and names why the last one did not finish`, () => {
        expect(stateCopyNews(synced({ stateCopy: { wanted: true } }))).toBeUndefined();
        expect(stateCopyNews(synced({ stateCopy: { wanted: true, failure: `no space left on device` } }))).toEqual({
            text: `conversations and settings not copied`,
            why: `no space left on device`,
        });
    });
});
