import { type FailureDetail, failureDetail } from "./failureDetail";

// The failures the funnel heard only the headline of (2026-11-21), as ic and the scripts print them whole.

it(`reads a stop's problem and fix, with the security software it blames, and no path`, () => {
    const block = [
        `ic was downloaded but not installed, and no copy is installed.`,
        `problem: the downloaded ic was removed from C:\\Users\\Ann Smith\\.intentic\\bin\\ic.download.exe as soon as it arrived. Security software on this PC (Norton 360) may be blocking ic.download.exe.`,
        `fix:     allow the folder C:\\Users\\Ann Smith\\.intentic\\bin, then run the same command again.`,
    ].join(`\n`);
    expect(failureDetail(block)).toEqual({
        problem: `the downloaded ic was removed from <path> as soon as it arrived. Security software on this PC (Norton 360) may be blocking ic.download.exe.`,
        fix: `allow the folder <path> then run the same command again.`,
        blockedBy: `security-software`,
        securityProduct: `Norton 360`,
    });
    // Where Security Center named none.
    const unnamed = failureDetail(`problem: Security software on this PC may be blocking x.`);
    expect([unnamed.blockedBy, unnamed.securityProduct]).toEqual([`security-software`, undefined]);
});

it(`carries every item of a list, numbered, with its title`, () => {
    const block = `2 things are in the way:\n1. WSL\nproblem: WSL is not installed.\nfix:     run wsl --install.\n2. Virtualization\nproblem: it is off.\nfix:     turn it on.`;
    expect(failureDetail(block)).toEqual({
        problem: `1. WSL: WSL is not installed. | 2. Virtualization: it is off.`,
        fix: `1. run wsl --install. | 2. turn it on.`,
        problemCount: 2,
    });
});

it(`is scrubbed of the account, a code and any path, and capped`, () => {
    const detail = failureDetail(`x\nproblem: ann@example.com on k7Q2xPz9 at /home/ann/.intentic/a.log for ann\nfix: ${`y`.repeat(400)}`, {
        home: `/home/ann`,
        code: `k7Q2xPz9`,
    });
    expect(detail.problem).toBe(`<email> on <code> at <path> for <user>`);
    expect(detail.fix).toHaveLength(300);
});

it.each<[string | undefined, FailureDetail]>([
    [`the engine stopped as it started (exit -1): Kod błędu: Wsl/Service/0x80072747`, { cause: `winsock-buffers` }],
    [`<3>WSL (12) ERROR: CreateProcessParseCommon:1067: getpwnam(root) failed 5`, { cause: `wsl-user-lookup` }],
    [`anything else`, {}],
    [undefined, {}],
])(`counts a known cause by its kind: %s`, (said, detail) => {
    expect(failureDetail(said)).toEqual(detail);
});
