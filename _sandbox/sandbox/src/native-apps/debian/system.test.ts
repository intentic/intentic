import { knownProgram, ownersOf } from "./system.js";

describe("ownersOf", () => {
    test("reads dpkg -S's answer, first package of a shared file, without its architecture", () => {
        const output = [
            "gimp: /usr/share/applications/gimp.desktop",
            "libreoffice-common, libreoffice-core:amd64: /usr/share/applications/libreoffice-startcenter.desktop",
            "diversion by dash from: /bin/sh",
            "dpkg-query: no path found matching pattern /usr/local/share/applications/x.desktop",
        ].join("\n");
        expect([...ownersOf(output)]).toEqual([
            ["/usr/share/applications/gimp.desktop", "gimp"],
            ["/usr/share/applications/libreoffice-startcenter.desktop", "libreoffice-common"],
        ]);
    });
});

describe("knownProgram", () => {
    test("is the entry's own program, or the one its runner is handed, never the runner", () => {
        expect(knownProgram(["/usr/bin/filezilla", "--site"])).toBe("/usr/bin/filezilla");
        expect(knownProgram(["env", "GDK_BACKEND=x11", "gimp"])).toBe("gimp");
        expect(knownProgram(["/usr/bin/python3", "/usr/bin/calibre"])).toBe("/usr/bin/calibre");
        expect(knownProgram(["java", "-jar", "app.jar"])).toBeUndefined();
        expect(knownProgram(["sh", "-c", "exec app"])).toBeUndefined();
        expect(knownProgram(["bash"])).toBeUndefined();
        expect(knownProgram([])).toBeUndefined();
    });
});
