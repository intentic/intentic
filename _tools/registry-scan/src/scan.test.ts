import { type RegistryFile, RegistryFileSchema } from "@intentic/registry";
import type { GithubReader, GithubRepo } from "./github.js";
import { scanRegistry } from "./scan.js";

const SCANNED_AT = "2026-08-01T00:00:00.000Z";
const A = "a".repeat(40);
const B = "b".repeat(40);
const LOADS = `import { h } from "vue";\nexport const activate = () => {};\n`;

const repo = (fullName: string, over: Partial<GithubRepo> = {}): GithubRepo => ({
    fullName,
    stars: 0,
    pushedAt: "2026-07-01T00:00:00Z",
    defaultBranch: "main",
    archived: false,
    ...over,
});

const manifest = (publisher: string, name: string, over: Record<string, string> = {}): string =>
    JSON.stringify({ publisher, name, version: "1.0.0", engines: { intentic: "^1.0.0" }, entry: "dist/extension.js", ...over });

// Every repo's branch points at commit A; `files` holds content at `${fullName}@${ref}:${path}`.
const fakeGithub = (found: GithubRepo[], files: Record<string, string>, unfound: GithubRepo[] = []): GithubReader => ({
    searchByTopic: async () => found,
    getRepo: async (fullName) => unfound.find((candidate) => candidate.fullName === fullName),
    headSha: async (fullName) => (fullName === "x/empty" ? undefined : A),
    readFile: async (fullName, ref, path) => files[`${fullName}@${ref}:${path}`],
});

const at = (fullName: string, body: string, bundle: string | undefined = LOADS, sha = A): Record<string, string> => ({
    [`${fullName}@${sha}:intentic-extension.json`]: body,
    ...(bundle === undefined ? {} : { [`${fullName}@${sha}:dist/extension.js`]: bundle }),
});

const listing = (name: string, source: Record<string, string>) => ({ name, kind: "extension", source });
const onGithub = (name: string, fullName: string, sha = A) => listing(name, { source: "github", repo: fullName, sha });
const file = (...plugins: unknown[]): RegistryFile => RegistryFileSchema.parse({ name: "intentic", plugins });

describe("proposals", () => {
    it("proposes an unlisted repo at its commit, named and described by its manifest, the repository's line standing in", async () => {
        const found = [repo("acme/incidents", { description: "Incident triage" }), repo("acme/own", { description: "an intentic extension" })];
        const own = { title: "Own", description: "Said by the manifest", category: "work" };
        const { proposals, warnings } = await scanRegistry(
            file(),
            fakeGithub(found, { ...at("acme/incidents", manifest("acme", "incidents")), ...at("acme/own", manifest("acme", "own", own)) }),
            SCANNED_AT,
        );
        const entry = { kind: "extension", trust: "listed", version: "1.0.0" };
        expect(proposals.map((proposal) => proposal.entry)).toEqual([
            { ...entry, name: "acme.incidents", description: "Incident triage", source: { source: "github", repo: "acme/incidents", sha: A } },
            { ...entry, name: "acme.own", ...own, source: { source: "github", repo: "acme/own", sha: A } },
        ]);
        expect(warnings).toEqual([]);
    });

    it("refuses a name held by a listing, on GitHub or not, or by an earlier proposal", async () => {
        const { proposals, warnings } = await scanRegistry(
            file(onGithub("acme.incidents", "acme/incidents"), listing("acme.self", { source: "url", url: "https://gitlab.com/acme/self.git", sha: B })),
            fakeGithub([repo("acme/incidents"), repo("typo/incidents"), repo("typo/self"), repo("first/new"), repo("typo/new")], {
                ...at("acme/incidents", manifest("acme", "incidents")),
                ...at("typo/incidents", manifest("acme", "incidents")),
                ...at("typo/self", manifest("acme", "self")),
                ...at("first/new", manifest("acme", "new")),
                ...at("typo/new", manifest("acme", "new")),
            }),
            SCANNED_AT,
        );
        expect(proposals.map((proposal) => proposal.repo)).toEqual(["first/new"]);
        expect(warnings).toEqual([
            "typo/incidents: claims acme.incidents, which is already listed from acme/incidents",
            "typo/self: claims acme.self, which is already listed from another source",
            "typo/new: claims acme.new, which is already proposed from first/new",
        ]);
    });

    it("skips, saying why, what could not be installed, and goes on", async () => {
        const { proposals, warnings } = await scanRegistry(
            file(),
            fakeGithub(["none", "invalid", "not-json", "old", "empty", "chunked", "fine"].map((name) => repo(`x/${name}`, { archived: name === "old" })), {
                ...at("x/invalid", JSON.stringify({ publisher: "x" })),
                ...at("x/not-json", "{ broken"),
                ...at("x/chunked", manifest("x", "chunked"), `import "./chunk.js";`),
                ...at("x/fine", manifest("x", "fine")),
            }),
            SCANNED_AT,
        );
        expect(proposals.map((proposal) => proposal.entry.name)).toEqual(["x.fine"]);
        expect(warnings).toEqual([
            expect.stringContaining(`x/none@${A}: no intentic-extension.json`),
            expect.stringContaining(`x/invalid@${A}: does not parse`),
            expect.stringContaining(`x/not-json@${A}: intentic-extension.json is not JSON`),
            "x/old: archived",
            "x/empty: no commit found on main",
            expect.stringContaining("./chunk.js"),
        ]);
    });
});

describe("facts", () => {
    it("refreshes every listing, found by topic or not, checked at its pinned commit rather than the branch", async () => {
        const subdir = (path: string) => ({ source: "git-subdir", url: "https://github.com/acme/mono.git", path, sha: B });
        const { facts, proposals, warnings } = await scanRegistry(
            file(onGithub("acme.pinned", "acme/pinned", B), onGithub("acme.quiet", "acme/quiet", B), listing("acme.one", subdir("one")), listing("acme.two", subdir("two"))),
            fakeGithub(
                [repo("acme/pinned", { stars: 40 }), repo("acme/mono")],
                {
                    ...at("acme/pinned", "{ broken on the branch"),
                    ...at("acme/pinned", manifest("acme", "pinned"), LOADS, B),
                    ...at("acme/quiet", manifest("acme", "quiet"), `import { helper } from "./chunk.js";`, B),
                    [`acme/mono@${B}:one/intentic-extension.json`]: manifest("acme", "one"),
                },
                [repo("acme/quiet", { stars: 7 })],
            ),
            SCANNED_AT,
        );

        expect(proposals).toEqual([]);
        expect(facts.scannedAt).toBe(SCANNED_AT);
        // Two listings in one repository are two rows.
        expect(facts.entries.map(({ name, stars, checks }) => [name, stars, checks?.manifest, checks?.bundle])).toEqual([
            ["acme.one", 0, "ok", "the manifest promises dist/extension.js, which is not at the pinned commit"],
            ["acme.pinned", 40, "ok", "ok"],
            ["acme.quiet", 7, "ok", expect.stringContaining("./chunk.js")],
            ["acme.two", 0, "no intentic-extension.json at the pinned commit", "unchecked"],
        ]);
        expect(warnings).toHaveLength(3);
    });

    it("warns about a listing whose repository vanished and drops it, and says nothing of one not on GitHub", async () => {
        const self = listing("acme.self", { source: "url", url: "https://gitlab.com/acme/self.git", sha: B });
        const { facts, warnings } = await scanRegistry(file(onGithub("acme.gone", "acme/gone"), self), fakeGithub([], {}), SCANNED_AT);
        expect(facts.entries).toEqual([]);
        expect(warnings).toEqual([expect.stringContaining("acme.gone: source repo acme/gone is gone")]);
    });
});
