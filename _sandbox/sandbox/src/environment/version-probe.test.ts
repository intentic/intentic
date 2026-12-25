import { clearVersionCache, parseVersion, probePackages, queryDpkg } from "./version-probe.js";

afterEach(() => clearVersionCache());

// One busy moment must not report an installed package as missing for the next five minutes.
test("an answered query is cached for the window; one that timed out or failed is asked again", async () => {
    let asked = 0;
    const answering = (stdout: string, answered: boolean) => async () => {
        asked += 1;
        return { stdout, answered };
    };
    expect((await probePackages(["imagemagick"], answering("", false))).get("imagemagick")).toEqual({ version: undefined, found: false });
    const installed = answering("imagemagick|ii |8:7.1.1.43+dfsg1-1\n", true);
    expect((await probePackages(["imagemagick"], installed)).get("imagemagick")).toEqual({ version: "7.1.1", found: true });
    await probePackages(["imagemagick"], installed);
    expect(asked).toBe(2);
});

test("dpkg's own exit for an unknown name is an answer; a kill at the timeout or no answer at all is not", async () => {
    const failing = (error: object) => (async () => { throw Object.assign(new Error("dpkg-query"), error); }) as unknown as Parameters<typeof queryDpkg>[1];
    expect(await queryDpkg(["nope"], failing({ code: 1, killed: false, stdout: "" }))).toEqual({ stdout: "", answered: true });
    expect(await queryDpkg(["x"], failing({ code: "ENOENT" }))).toEqual({ stdout: "", answered: true });
    expect(await queryDpkg(["x"], failing({ code: null, killed: true, signal: "SIGTERM", stdout: "x|ii |1\n" }))).toEqual({ stdout: "x|ii |1\n", answered: false });
    expect(await queryDpkg(["x"], failing({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }))).toEqual({ stdout: "", answered: false });
});

test("a version is read out of whatever shape a tool prints it in", () => {
    expect(parseVersion("ffmpeg version 6.1.1-3ubuntu5 Copyright (c)")).toBe("6.1.1");
    expect(parseVersion("Docker version 27.3.1, build ce1223035a")).toBe("27.3.1");
    expect(parseVersion("no numbers here")).toBeUndefined();
});
