import { DownloadMismatch, DownloadRefused } from "@intentic/base/download";
import { archiveFailure, archiveProblemOf, componentsPath, debianMirror, inReleaseName, ListProblem, releaseSha256 } from "./archive-load.js";

const SOURCES = `Types: deb
URIs: http://deb.debian.org/debian
Suites: trixie trixie-updates
Components: main
Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp

Types: deb
URIs: http://deb.debian.org/debian-security
Suites: trixie-security
Components: main
Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp

Types: deb
URIs: https://dl.winehq.org/wine-builds/debian
Suites: trixie
Components: main
Signed-By: /etc/apt/keyrings/winehq-archive.key
`;

const RELEASE = `MD5Sum:
 d0a9a506f20843b3f5f658644df4a3e5     3934 main/dep11/Components-amd64.yml.gz
SHA256:
 b40fc7d6f3590453006447331cb8a11c81ef2b794f89bf98d80bb7e4f78964ed 23550748 main/dep11/Components-amd64.yml
 782b0a6b58526790764605aabf84356d1cfa7fda562d1b154ccb8998da73a9a2  8046370 main/dep11/Components-amd64.yml.gz
SHA1:
 045c1ae09a8753f4947359371b9dd4cf    41520 main/dep11/Components-amd64.yml.gz
`;

test("the mirror is Debian's own suite, not Wine, security or updates", () => {
    expect(debianMirror(SOURCES, "trixie")).toEqual({
        uri: "http://deb.debian.org/debian",
        suite: "trixie",
        signedBy: "/usr/share/keyrings/debian-archive-keyring.pgp",
    });
    expect(debianMirror(SOURCES, "bookworm")).toBeUndefined();
});

test("the list file is named the way apt names InRelease", () => {
    expect(inReleaseName("http://deb.debian.org/debian/", "trixie")).toBe("deb.debian.org_debian_dists_trixie_InRelease");
    expect(componentsPath("amd64")).toBe("main/dep11/Components-amd64.yml.gz");
    expect(componentsPath("arm64")).toBe("main/dep11/Components-arm64.yml.gz");
});

test("the checksum is the SHA256 of the gzip, not the MD5 and not the uncompressed file", () => {
    expect(releaseSha256(RELEASE, "main/dep11/Components-amd64.yml.gz")).toEqual({
        sha256: "782b0a6b58526790764605aabf84356d1cfa7fda562d1b154ccb8998da73a9a2",
        size: 8046370,
    });
    expect(releaseSha256(RELEASE, "main/missing")).toBeUndefined();
});

test("a failed read says whether the network or the signature stopped it", () => {
    const refused = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
    expect(archiveProblemOf(refused)).toBe("offline");
    expect(archiveProblemOf(new DownloadRefused("http://deb.debian.org/debian", 503))).toBe("offline");
    expect(archiveProblemOf(new DownloadMismatch(3, "aa", { sha256: "bb", size: 4 }))).toBe("signature");
    expect(archiveProblemOf(new ListProblem("signature"))).toBe("signature");
    expect(archiveProblemOf(new Error("ENOENT"))).toBe("unread");
    expect(archiveFailure("offline")).toContain("network");
    expect(archiveFailure("signature")).toContain("signature");
    expect(archiveFailure("unread")).toContain("could not be read");
});
