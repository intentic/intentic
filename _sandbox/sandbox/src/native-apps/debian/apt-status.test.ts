import { aptFailure, autoRemovable, downloadOf, parseAptStatus } from "./apt-status.js";

test.each([
    ["dlstatus:3:42.5:Downloading libgimp", { kind: "download", percent: 42.5, words: "Downloading libgimp" }],
    ["pmstatus:gimp:80:Installing gimp (amd64)", { kind: "install", item: "gimp", percent: 80, words: "Installing gimp (amd64)" }],
    // An error's item and words hold colons of their own.
    ["pmerror:gimp:amd64:50:subprocess: returned error 1", { kind: "error", item: "gimp:amd64", words: "subprocess: returned error 1" }],
    ["Reading package lists...", undefined],
] as const)("apt's status line %s", (line, status) => {
    expect(parseAptStatus(line)).toEqual(status);
});

test("a download is the archives --print-uris names, nothing when everything is fetched already", () => {
    const printed = [
        "'http://deb.debian.org/debian/pool/main/g/gimp/gimp_3.0.4_amd64.deb' gimp_3.0.4_amd64.deb 5040000 SHA256:aa",
        "'http://deb.debian.org/debian/pool/main/b/babl/libbabl_0.1_amd64.deb' libbabl_0.1_amd64.deb 1200 SHA256:bb",
        "Some other line",
    ].join("\n");
    expect(downloadOf(printed)).toEqual({ bytes: 5_041_200, files: 2 });
    expect(downloadOf("")).toEqual({ bytes: 0, files: 0 });
});

test.each([
    ["apt's own E: line", "Reading package lists...\nE: Unable to locate package nope\nW: something\n", "E: Unable to locate package nope"],
    ["else the last lines", "one\ntwo\nthree\nfour\n", "two three four"],
    ["else the words given", "\n\n", "apt said nothing"],
])("a failure is told by %s", (_what, output, told) => {
    expect(aptFailure(output, "apt said nothing")).toBe(told);
});

test("a simulated autoremove names what it would take out", () => {
    const simulated = "Reading package lists...\nRemv libpoco100 [1.14]\nRemv lsb-release [12.1-1]\nRemv libfoo:i386 [2]\n";
    expect([...autoRemovable(simulated)]).toEqual(["libpoco100", "lsb-release", "libfoo:i386"]);
});
