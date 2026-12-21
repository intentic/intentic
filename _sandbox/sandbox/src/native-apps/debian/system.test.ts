import { ownersOf } from "./system.js";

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
