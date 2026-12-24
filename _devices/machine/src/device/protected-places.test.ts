import { protectedAt, protectedPlaces, protectedWithin } from "./protected-places.js";

/* Which places the file tools keep out of, judged without a disk: every platform's names under a home, how a root opens
   one, and the spellings Windows and macOS read as the same name. */

const HOME = "/home/me";
const places = protectedPlaces(HOME, {}, "linux");
const at = (path: string, roots: readonly string[] = [HOME]): string | undefined => protectedAt(path, places, roots, "linux")?.path;

test("a credential place under the home folder is kept out of, and what sits beside it is not", () => {
    expect(at("/home/me/.ssh")).toBe("/home/me/.ssh");
    expect(at("/home/me/.ssh/id_ed25519")).toBe("/home/me/.ssh");
    expect(at("/home/me/.intentic/machine/device.json")).toBe("/home/me/.intentic");
    expect(at("/home/me/.docker/config.json")).toBe("/home/me/.docker/config.json");
    expect(at("/home/me/.config/google-chrome/Default/Cookies")).toBe("/home/me/.config/google-chrome");
    for (const beside of [".sshrc", ".docker/daemon.json", ".claude/settings.json", "projects/app/.env"]) {
        expect(at(`/home/me/${beside}`)).toBeUndefined();
    }
});

// The daemon's provider-key import reads these with read_file (migrations/provider-keys.ts); keeping them out would end it.
test.each([".hermes/.env", ".hermes/auth.json", ".local/share/opencode/auth.json", ".gemini/.env", ".codex/auth.json", ".openclaw/agents/main/agent/auth-profiles.json"])(
    "%s, which the provider-key import reads, stays readable",
    (file) => {
        expect(at(`/home/me/${file}`)).toBeUndefined();
    },
);

// An unnarrowed card reads as the home folder, so a root that merely holds a place cannot be what opens it.
test("a root opens a place only by naming it or a folder inside it, and then only what that root holds", () => {
    expect(at("/home/me/.ssh/id_ed25519", [HOME, "/home/me/.ssh"])).toBeUndefined();
    expect(at("/home/me/.ssh/id_ed25519", ["/"])).toBe("/home/me/.ssh");
    expect(at("/home/me/.ssh/public/key.pub", ["/home/me/.ssh/public"])).toBeUndefined();
    expect(at("/home/me/.ssh/id_ed25519", ["/home/me/.ssh/public"])).toBe("/home/me/.ssh");
});

test("the config folders the environment moves are kept out of where it puts them", () => {
    const windows = protectedPlaces("C:\\Users\\Me", { APPDATA: "D:\\Roaming" }, "win32");
    const hit = (path: string): string | undefined => protectedAt(path, windows, ["C:\\Users\\Me", "D:\\"], "win32")?.path;
    expect(hit("D:\\Roaming\\Microsoft\\Credentials\\ABC")).toBe("D:\\Roaming\\Microsoft\\Credentials");
    expect(hit("C:\\Users\\Me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data")).toBe("C:\\Users\\Me\\AppData\\Local\\Google\\Chrome");
    const xdg = protectedPlaces(HOME, { XDG_CONFIG_HOME: "/data/config" }, "linux");
    // The default one stays protected beside it.
    for (const config of ["/data/config", "/home/me/.config"]) {
        expect(protectedAt(`${config}/gcloud/credentials.db`, xdg, ["/"], "linux")?.path).toBe(`${config}/gcloud`);
    }
});

// NTFS ignores case, and Windows opens `.ssh.`, `.ssh ` and `.netrc::$DATA` as the names without the suffix.
test("a place is matched in every spelling the platform opens as it", () => {
    const windows = protectedPlaces("C:\\Users\\Me", {}, "win32");
    const hit = (path: string): string | undefined => protectedAt(path, windows, ["C:\\Users\\Me"], "win32")?.path;
    expect(hit("c:\\users\\me\\.SSH\\id_rsa")).toBe("C:\\Users\\Me\\.ssh");
    expect(hit("C:\\Users\\Me\\.ssh.\\authorized_keys")).toBe("C:\\Users\\Me\\.ssh");
    expect(hit("C:\\Users\\Me\\.ssh \\authorized_keys")).toBe("C:\\Users\\Me\\.ssh");
    expect(hit("C:\\Users\\Me\\.netrc::$DATA")).toBe("C:\\Users\\Me\\.netrc");
    const mac = protectedPlaces("/Users/me", {}, "darwin");
    expect(protectedAt("/Users/me/library/KEYCHAINS/login.keychain-db", mac, ["/Users/me"], "darwin")?.path).toBe("/Users/me/Library/Keychains");
    // On Linux only as it is spelled.
    expect(at("/home/me/.SSH/id_rsa")).toBeUndefined();
});

// A tar of a folder, or its move to the trash, takes everything under it: opening part of a place does not open the rest.
test("a folder taken whole names the places inside it that no root opens all of", () => {
    const within = (folder: string, roots: readonly string[]): string[] => protectedWithin(folder, places, roots, "linux").map((place) => place.path);
    expect(within("/home/me/.config", [HOME])).toContain("/home/me/.config/gcloud");
    expect(within("/home/me", [HOME, "/home/me/.ssh"])).not.toContain("/home/me/.ssh");
    expect(within("/home/me", [HOME, "/home/me/.ssh/public"])).toContain("/home/me/.ssh");
    expect(within("/home/me/projects", [HOME])).toEqual([]);
});
