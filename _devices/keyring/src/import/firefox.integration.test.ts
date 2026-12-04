import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFirefoxProfiles, readFirefoxLogins } from "./firefox.js";
import { makeProfile } from "./firefox.testing.js";

// Firefox profiles on disk, made the way NSS writes them (firefox.testing.ts): found through profiles.ini under a snap's
// home, read while Firefox holds key4.db open without the profile changing by a byte, and locked with a primary
// password that is asked for, refused when wrong and used when right.

let home: string;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "intentic-firefox-test-"));
});

afterEach(async () => {
    await rm(home, { recursive: true, force: true });
});

const LOGINS = [
    { hostname: "https://github.com", username: "ann", password: "gh-pässword" },
    { hostname: "https://accounts.example.com", username: "ann@example.com", password: "aes-encrypted", cipher: "aes" as const },
];

// Every file in a folder and a hash of its bytes: what "not changed" means for a profile.
const snapshot = async (dir: string): Promise<Record<string, string>> => {
    const names = (await readdir(dir)).sort();
    return Object.fromEntries(await Promise.all(names.map(async (name) => [name, createHash("sha256").update(await readFile(join(dir, name))).digest("hex")] as const)));
};

describe("readFirefoxLogins", () => {
    it("reads a profile with no primary password while Firefox holds it open, leaving the profile as it was", async () => {
        const profile = join(home, "abcd.default-release");
        const made = await makeProfile(profile, LOGINS, { running: true, extra: [{ hostname: "https://broken.example.com", encryptedUsername: "MAA=", encryptedPassword: "MAA=", encType: 1 }, { hostname: 42 }] });
        try {
            const before = await snapshot(profile);
            expect(Object.keys(before)).toContain("key4.db-wal");
            const read = await readFirefoxLogins(profile);
            expect(read).toEqual({
                ok: true,
                logins: [
                    { url: "https://github.com", username: "ann", password: "gh-pässword" },
                    { url: "https://accounts.example.com", username: "ann@example.com", password: "aes-encrypted" },
                ],
                skipped: 2,
            });
            expect(await snapshot(profile)).toEqual(before);
        } finally {
            made.running?.close();
        }
    });

    it("asks for a primary password, says when it is the wrong one, and reads with the right one", async () => {
        const profile = join(home, "locked.default");
        await makeProfile(profile, LOGINS, { primaryPassword: "corrèct horse" });
        expect(await readFirefoxLogins(profile)).toEqual({ ok: false, code: "primary-password", wrong: false });
        expect(await readFirefoxLogins(profile, "battery staple")).toEqual({ ok: false, code: "primary-password", wrong: true });
        const read = await readFirefoxLogins(profile, "corrèct horse");
        expect(read.ok && read.logins.map((login) => login.password)).toEqual(["gh-pässword", "aes-encrypted"]);
    });

    it("reads the SHA-1/3DES key store of Firefox 58 to 74, and says a profile older than that cannot be read", async () => {
        const profile = join(home, "old.default");
        await makeProfile(profile, LOGINS.slice(0, 1), { primaryPassword: "pw", scheme: "sha1-3des" });
        expect(await readFirefoxLogins(profile, "nope")).toEqual({ ok: false, code: "primary-password", wrong: true });
        expect(await readFirefoxLogins(profile, "pw")).toMatchObject({ ok: true, logins: [{ username: "ann", password: "gh-pässword" }] });
        const ancient = join(home, "ancient.default");
        await mkdir(ancient);
        await writeFile(join(ancient, "logins.json"), JSON.stringify({ logins: [] }));
        expect(await readFirefoxLogins(ancient)).toMatchObject({ ok: false, code: "unreadable" });
    });
});

describe("findFirefoxProfiles", () => {
    it("lists a snap's profiles that hold logins, the default first, saying which needs a primary password", async () => {
        const root = join(home, "snap", "firefox", "common", ".mozilla", "firefox");
        await makeProfile(join(root, "aaaa.default"), LOGINS.slice(0, 1), { primaryPassword: "pw" });
        await makeProfile(join(root, "bbbb.default-release"), LOGINS);
        await mkdir(join(root, "cccc.empty"));
        await writeFile(
            join(root, "profiles.ini"),
            ["[Install123]", "Default=bbbb.default-release", "", "[Profile0]", "Name=default", "IsRelative=1", "Path=aaaa.default", "", "[Profile1]", "Name=default-release", "IsRelative=1", "Path=bbbb.default-release", "", "[Profile2]", "Name=empty", "IsRelative=1", "Path=cccc.empty"].join("\n"),
        );
        expect(await findFirefoxProfiles({ home, env: {}, platform: "linux" })).toEqual([
            { name: "default-release", path: join(root, "bbbb.default-release"), default: true, install: "snap", logins: 2, primaryPassword: false },
            { name: "default", path: join(root, "aaaa.default"), default: false, install: "snap", logins: 1, primaryPassword: true },
        ]);
    });
});
