import { landFailureOf } from "../land-failure.js";

// What the land on 10-31 06:00 died on, as execFile reported it: the command line, then git's stderr whole.
const INFLATE = new Error(`Command failed: git --no-optional-locks -c core.fileMode=false -C /work diff --binary -M 3222b3e edac976
error: inflate: data stream error (unknown compression method)
error: unable to unpack ff5612cb43c508638c7df39020e8c19accb3d8f9 header
fatal: loose object ff5612cb43c508638c7df39020e8c19accb3d8f9 (stored in /history/gits/root/objects/ff/5612cb43c508638c7df39020e8c19accb3d8f9) is corrupt`);

test("a land that died on damaged git storage is kept as repository corruption, not as git's raw words alone", () => {
    expect(landFailureOf(INFLATE)).toEqual({ reason: INFLATE.message, code: "repo_corrupt" });
});

test("a checkout that lost its history is not mistaken for damaged storage", () => {
    for (const said of ["Command failed: git diff\nfatal: bad object 3e03077", "Command failed: git diff c0 3e\nfatal: ambiguous argument 'c0': unknown revision or path not in the working tree."]) {
        expect(landFailureOf(new Error(said))).toEqual({ reason: said, code: "unlinked" });
    }
});

// Without a code, the editor and the phone had only git's English to show for it ("corrupt patch at line 7").
test("whatever else git refuses is a refusal, and only the sandbox's own sentence goes without a kind", () => {
    const patch = "Command failed: git apply --check x.patch\nerror: corrupt patch at line 7";
    expect(landFailureOf(new Error(patch))).toEqual({ reason: patch, code: "git_refused" });
    expect(landFailureOf(new Error("The workspace is being moved."))).toEqual({ reason: "The workspace is being moved." });
});
