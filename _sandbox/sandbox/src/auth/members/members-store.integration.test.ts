import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManifestUnreadableError } from "../../store/json-file.js";
import { fileMembersStore } from "../auth.js";

// The members file on disk: what a grant writes, and what a row the daemon would refuse reads as, since the file
// is hand-editable.
const storePath = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), "members-")), "members.json");

test("an opt-in round-trips, survives a re-grade that does not mention it, and goes when the owner takes it back", async () => {
    const path = await storePath();
    const store = fileMembersStore(path);
    await store.add("bo@example.org", { tier: "viewer", emailSignIn: true });
    await expect(store.list()).resolves.toEqual([{ email: "bo@example.org", tier: "viewer", emailSignIn: true }]);
    await store.add("bo@example.org", { tier: "collaborator" });
    await expect(store.list()).resolves.toEqual([{ email: "bo@example.org", tier: "collaborator", emailSignIn: true }]);
    await store.add("bo@example.org", { tier: "collaborator", emailSignIn: false });
    await expect(store.list()).resolves.toEqual([{ email: "bo@example.org", tier: "collaborator" }]);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ members: [{ email: "bo@example.org", tier: "collaborator" }] });
});

// An absent area list is the whole workspace, so a guest row without one would reach every assistant in it and a writer
// row would grant changing every file. Skipped, that person has no access at all, which is the safe direction.
test("a guest or writer row naming no area is skipped on read, the rest of the roster kept, one stored with a `role` read as its tier", async () => {
    const path = await storePath();
    await writeFile(
        path,
        JSON.stringify({
            members: [
                { email: "d@x.com", tier: "guest" },
                { email: "e@x.com", tier: "guest", areas: [] },
                { email: "w@x.com", tier: "writer" },
                { email: "x@x.com", tier: "writer", areas: [] },
                { email: "v@x.com", tier: "viewer" },
                { email: "r@x.com", role: "maintainer" },
            ],
        }),
    );
    await expect(fileMembersStore(path).list()).resolves.toEqual([
        { email: "v@x.com", tier: "viewer" },
        { email: "r@x.com", tier: "maintainer" },
    ]);
});

// Setting an unreadable roster aside and writing a fresh one would keep the one person just granted and drop everybody
// else for good. Refused instead: the file stays as it was for a person to fix, and nobody is granted or removed.
test("a roster this build cannot read refuses a grant and a removal, and stays as it was", async () => {
    const path = await storePath();
    await writeFile(path, `{"members": [{"email": "ada@example.com", "tier": "viewer"}`, "utf8");
    const store = fileMembersStore(path);
    await expect(store.add("grace@example.com", { tier: "viewer" })).rejects.toBeInstanceOf(ManifestUnreadableError);
    await expect(store.remove("ada@example.com")).rejects.toBeInstanceOf(ManifestUnreadableError);
    expect(await readFile(path, "utf8")).toBe(`{"members": [{"email": "ada@example.com", "tier": "viewer"}`);
    expect(existsSync(`${path}.corrupt`)).toBe(false);
});
