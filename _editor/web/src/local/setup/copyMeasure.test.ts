import type { LocalFolderSetup } from "../../app/environments/localHost";
import { copyMeasureOf } from "./copyMeasure";

const measured = (status: string | undefined, copy?: LocalFolderSetup[`copy`]) => {
    const { percent, step, detail } = copyMeasureOf({
        state: `copying`,
        name: `shop`,
        status,
        heldBy: [],
        made: true,
        hasLog: false,
        startedAt: undefined,
        ...(copy === undefined ? {} : { copy }),
    });
    return [percent, step, detail];
};

// From the sync's own word and counts, never a guess: no figure where nothing counts, never more crossed than there is,
// and never the end before the sync says it.
it.each<[string | undefined, LocalFolderSetup[`copy`], [number | undefined, string, string | undefined]]>([
    [undefined, undefined, [0, `Connecting to the sandbox`, undefined]],
    [`scanning`, undefined, [1, `Counting files`, undefined]],
    [`reconciling`, { files: 330, bytes: 3 * 1024 ** 2 }, [2, `Comparing files`, `330 files · 3.0 MB`]],
    [`staging-beta`, undefined, [undefined, `Copying files`, undefined]],
    [`staging-beta`, { stagedFiles: 0, stagingFiles: 1 }, [3, `0 of 1 file`, undefined]],
    [
        `staging-beta`,
        { files: 328, bytes: 2_000_000, stagedFiles: 164, stagingFiles: 328, stagedBytes: 1_000_000 },
        [50, `164 of 328 files`, `977 KB of 1.9 MB`],
    ],
    [`staging-beta`, { files: 2, bytes: 100, stagedFiles: 2, stagingFiles: 2, stagedBytes: 140 }, [97, `2 of 2 files`, `100 B of 100 B`]],
    [`saving`, undefined, [98, `Putting files in place`, undefined]],
])(`measures a first copy at %s with %j`, (status, copy, expected) => {
    expect(measured(status, copy)).toEqual(expected);
});
