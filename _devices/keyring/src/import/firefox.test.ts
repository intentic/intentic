import { randomBytes } from "node:crypto";
import { firefoxImportRows, firefoxRoots, parseProfilesIni } from "./firefox.js";
import { loginValue, pbeBlob } from "./firefox.testing.js";
import { decryptLoginValue, decryptPbe, passwordChecks } from "./nss.js";

// What reading a Firefox profile is made of, without a disk: where each install keeps profiles.ini, which profile it
// names and opens first, NSS's two key-store schemes and two login ciphers, and which logins have a place to go.

describe("firefoxRoots", () => {
    it("looks where a deb, a snap and a flatpak Firefox keep their profiles on Linux, and in %APPDATA% on Windows", () => {
        expect(firefoxRoots("/home/ann", {}, "linux")).toEqual([
            { dir: "/home/ann/.mozilla/firefox", install: "firefox" },
            { dir: "/home/ann/.config/mozilla/firefox", install: "firefox" },
            { dir: "/home/ann/snap/firefox/common/.mozilla/firefox", install: "snap" },
            { dir: "/home/ann/.var/app/org.mozilla.firefox/.mozilla/firefox", install: "flatpak" },
            { dir: "/home/ann/.var/app/org.mozilla.firefox/config/mozilla/firefox", install: "flatpak" },
        ]);
        expect(firefoxRoots("C:\\Users\\Ann", { APPDATA: "D:\\Roaming" }, "win32")[0]).toEqual({ dir: "D:\\Roaming\\Mozilla\\Firefox", install: "firefox" });
        expect(firefoxRoots("C:\\Users\\Ann", {}, "win32")[0]?.dir).toBe("C:\\Users\\Ann\\AppData\\Roaming\\Mozilla\\Firefox");
    });
});

describe("parseProfilesIni", () => {
    it("resolves relative and absolute folders, and takes the install's default over a profile's own mark", () => {
        const ini = [
            "[Install4F96D1932A9F858E]",
            "Default=abcd.default-release",
            "Locked=1",
            "",
            "[Profile1]",
            "Name=default",
            "IsRelative=1",
            "Path=wxyz.default",
            "Default=1",
            "",
            "[Profile0]",
            "Name=default-release",
            "IsRelative=1",
            "Path=abcd.default-release",
            "",
            "[Profile2]",
            "Name=work",
            "IsRelative=0",
            "Path=/data/firefox/work",
            "",
            "[General]",
            "StartWithLastProfile=1",
        ].join("\n");
        expect(parseProfilesIni(ini, "/home/ann/.mozilla/firefox", "linux")).toEqual([
            { name: "default", path: "/home/ann/.mozilla/firefox/wxyz.default", default: false },
            { name: "default-release", path: "/home/ann/.mozilla/firefox/abcd.default-release", default: true },
            { name: "work", path: "/data/firefox/work", default: false },
        ]);
    });

    it("reads Windows' Profiles/ folders and CRLF, and a profile's own mark where no install names one", () => {
        const ini = "[Profile0]\r\nName=default-release\r\nIsRelative=1\r\nPath=Profiles/abcd.default-release\r\nDefault=1\r\n";
        expect(parseProfilesIni(ini, "C:\\Users\\Ann\\AppData\\Roaming\\Mozilla\\Firefox", "win32")).toEqual([
            { name: "default-release", path: "C:\\Users\\Ann\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abcd.default-release", default: true },
        ]);
    });
});

describe("NSS", () => {
    const keys = { des: randomBytes(24), aes: randomBytes(32) };
    const held = new Map([["f8000000000000000000000000000001", [keys.des, keys.aes]]]);

    it("opens a PBES2 key store with its primary password and no other, and an old SHA-1/3DES one likewise", () => {
        const salt = randomBytes(20);
        for (const scheme of ["pbes2", "sha1-3des"] as const) {
            const check = pbeBlob(Buffer.from("password-check"), salt, "hunter2", scheme);
            expect(passwordChecks(check, salt, "hunter2")).toBe(true);
            expect(passwordChecks(check, salt, "")).toBe(false);
            expect(passwordChecks(check, salt, "hunter3")).toBe(false);
            expect(decryptPbe(pbeBlob(keys.aes, salt, "", scheme), salt, "")).toEqual(keys.aes);
        }
    });

    it("decrypts a login made with the 3DES key and one made with the AES key under the same id", () => {
        expect(decryptLoginValue(loginValue("cömplex pässword", keys, "3des"), held)).toBe("cömplex pässword");
        expect(decryptLoginValue(loginValue("aes one", keys, "aes"), held)).toBe("aes one");
        expect(decryptLoginValue(loginValue("x", keys), new Map())).toBeUndefined();
    });
});

describe("firefoxImportRows", () => {
    it("takes a site by its host and an Android app by its package, and counts what has no place", () => {
        const { rows, skipped } = firefoxImportRows([
            { url: "https://www.GitHub.com:8443", username: " ann ", password: "p1" },
            { url: "android://Ab12==@com.fortinet.forticlient/", username: "", password: "p2" },
            { url: "http://localhost:3000", username: "dev", password: "p3" },
            { url: "chrome://FirefoxAccounts", username: "ann@example.com", password: "p4" },
            { url: "moz-proxy://proxy.example.com:3128", username: "ann", password: "p5" },
        ]);
        expect(rows).toEqual([
            { origin: { kind: "site", host: "github.com" }, username: "ann", value: "p1" },
            { origin: { kind: "package", package: "com.fortinet.forticlient" }, value: "p2" },
            { origin: { kind: "site", host: "localhost" }, username: "dev", value: "p3" },
        ]);
        expect(skipped).toBe(2);
    });
});
