import { aptFailure, autoRemovable, downloadOf, parseAptStatus } from "./apt-status.js";

describe("parseAptStatus", () => {
    test("reads a download line's percent", () => {
        expect(parseAptStatus("dlstatus:3:42.5:Downloading libgimp")).toEqual({ kind: "download", percent: 42.5, words: "Downloading libgimp" });
    });

    test("reads dpkg's line with the package it is at", () => {
        expect(parseAptStatus("pmstatus:gimp:80:Installing gimp (amd64)")).toEqual({ kind: "install", item: "gimp", percent: 80, words: "Installing gimp (amd64)" });
    });

    test("reads an error whose item and words hold colons", () => {
        expect(parseAptStatus("pmerror:gimp:amd64:50:subprocess: returned error 1")).toEqual({ kind: "error", item: "gimp:amd64", words: "subprocess: returned error 1" });
    });

    test("ignores what is not a status line", () => {
        expect(parseAptStatus("Reading package lists...")).toBeUndefined();
    });
});

describe("downloadOf", () => {
    test("sums the archives --print-uris names", () => {
        const printed = [
            "'http://deb.debian.org/debian/pool/main/g/gimp/gimp_3.0.4_amd64.deb' gimp_3.0.4_amd64.deb 5040000 SHA256:aa",
            "'http://deb.debian.org/debian/pool/main/b/babl/libbabl_0.1_amd64.deb' libbabl_0.1_amd64.deb 1200 SHA256:bb",
            "Some other line",
        ].join("\n");
        expect(downloadOf(printed)).toEqual({ bytes: 5_041_200, files: 2 });
    });

    test("is nothing when everything is fetched already", () => {
        expect(downloadOf("")).toEqual({ bytes: 0, files: 0 });
    });
});

describe("aptFailure", () => {
    test("picks apt's E: lines over the rest", () => {
        const output = "Reading package lists...\nE: Unable to locate package nope\nW: something\n";
        expect(aptFailure(output, "none")).toBe("E: Unable to locate package nope");
    });

    test("falls back to the last lines, then to the words given", () => {
        expect(aptFailure("one\ntwo\nthree\nfour\n", "none")).toBe("two three four");
        expect(aptFailure("\n\n", "apt said nothing")).toBe("apt said nothing");
    });
});

describe("autoRemovable", () => {
    test("names what a simulated autoremove would take out", () => {
        const simulated = "Reading package lists...\nRemv libpoco100 [1.14]\nRemv lsb-release [12.1-1]\nRemv libfoo:i386 [2]\n";
        expect([...autoRemovable(simulated)]).toEqual(["libpoco100", "lsb-release", "libfoo:i386"]);
    });
});
