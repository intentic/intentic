import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { Caller } from "../../auth/auth.js";
import { landsInside, reachOf, sharedPath } from "./files-reach.js";

// What a contact reaches of the folders this sandbox shares: the grant's folders, met with a person's own areas here for
// a person-scoped contact, never more; and every path it names held to that, as spelled and as it lands on disk.

const AREAS: readonly Area[] = [
    { id: "handbook", folders: ["docs/handbook"] },
    { id: "sales", folders: ["sales"] },
];
const SANDBOX = { kind: "sandbox" } as const;
const ADA = { kind: "person", person: "ada@acme.test" } as const;
const grant = (folders: string[], write = false) => ({ folders, write });

test("a sandbox-scoped contact reaches the grant's folders, and writes there only with `write`", () => {
    expect(reachOf(grant(["docs", "./docs/", "sales"]), SANDBOX, AREAS, undefined)).toEqual({ read: ["docs", "sales"], write: [] });
    expect(reachOf(grant(["docs"], true), SANDBOX, AREAS, undefined)).toEqual({ read: ["docs"], write: ["docs"] });
});

test("a person-scoped contact reaches only what of the grant its person's areas hold, and nothing once off the roster", () => {
    const ada: Caller = { email: "ada@acme.test", tier: "collaborator", areas: ["handbook"] };
    expect(reachOf(grant(["docs", "sales"], true), ADA, AREAS, ada)).toEqual({ read: ["docs/handbook"], write: ["docs/handbook"] });
    // Whole-workspace people reach the grant's folders as named, never more.
    const max: Caller = { email: "max@acme.test", tier: "maintainer" };
    expect(reachOf(grant(["docs"]), ADA, AREAS, max)).toEqual({ read: ["docs"], write: [] });
    // Edits narrower than sight narrow the write reach alone.
    const reader: Caller = { email: "ada@acme.test", tier: "collaborator", areas: ["handbook", "sales"], edits: "none" };
    expect(reachOf(grant(["docs", "sales"], true), ADA, AREAS, reader)).toEqual({ read: ["sales", "docs/handbook"], write: [] });
    expect(reachOf(grant(["docs"], true), ADA, AREAS, undefined)).toEqual({ read: [], write: [] });
});

test("a path is folded, then refused outside the folders, inside a .git, or in the sandbox's own configuration", () => {
    expect(sharedPath("docs/./a/../b.md", ["docs"])).toEqual({ ok: true, path: "docs/b.md" });
    expect(sharedPath("docs/../secret.md", ["docs"])).toMatchObject({ ok: false, why: expect.stringContaining("outside the shared folders") });
    expect(sharedPath("../etc/passwd", ["docs"])).toMatchObject({ ok: false });
    expect(sharedPath("/etc/passwd", ["docs"])).toMatchObject({ ok: false });
    expect(sharedPath("docs/repo/.git/config", ["docs"])).toMatchObject({ ok: false, why: expect.stringContaining(".git") });
    expect(sharedPath("docs2/a.md", ["docs"])).toMatchObject({ ok: false });
    expect(sharedPath("docs/a.md", [])).toMatchObject({ ok: false, why: expect.stringContaining("no folder here is shared") });
    expect(sharedPath(".intentic/config/areas.json", [".intentic"])).toMatchObject({ ok: false, why: expect.stringContaining("configuration") });
});

test("where a path really lands must still be inside the folders", () => {
    expect(landsInside("docs/a.md", ["docs"])).toBe(true);
    expect(landsInside("secret/a.md", ["docs"])).toBe(false);
    expect(landsInside("docs/.git/HEAD", ["docs"])).toBe(false);
    expect(landsInside("", ["docs"])).toBe(false);
});
