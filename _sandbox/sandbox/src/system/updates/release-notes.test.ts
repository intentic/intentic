import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { expireTimeouts, stalledFetch } from "../../http/fetch.testing.js";
import { RELEASE_FETCH_TIMEOUT_MS } from "./version-check.js";
import { breakingNotes, readReleases, refreshReleaseNotes, updateNotes, withdrawnRelease } from "./release-notes.js";

afterEach(() => {
    unstubAllGlobals();
});

// The body shape publish-github.sh writes: the user-facing section first, the commit-subject grouping under it.
const RELEASE_BODY = [
    "## What's new",
    "",
    "- Your models stay in the order you set them.",
    "- The commit box keeps a full message.",
    "",
    "### Features",
    "",
    "- ordered model picker",
    "- a background loader for the whole app",
    "",
    "### Other",
    "",
    "- audit rail icons",
].join("\n");

const releasesResponse = (releases: unknown): Response => new Response(JSON.stringify(releases), { status: 200 });

test("collects every breaking sentence in the gap, and a release that only breaks still counts", async () => {
    stubGlobal("fetch", async () =>
        releasesResponse([
            { tag_name: "v1.188.0", body: "## Breaking changes\n\n- The export command is gone.\n" },
            { tag_name: "v1.187.0", body: "## What's new\n\n- Middle thing.\n" },
            { tag_name: "v1.186.0", body: "## What's new\n\n- Already installed.\n" },
        ]),
    );
    await refreshReleaseNotes();
    expect(breakingNotes("1.186.0")).toEqual(["The export command is gone."]);
    expect(updateNotes("1.186.0")).toEqual(["Middle thing."]);
    expect(breakingNotes("1.188.0")).toEqual([]);
});

test("a GitHub that never answers times the refresh out and keeps the cached notes", async () => {
    stubGlobal("fetch", async () => releasesResponse([{ tag_name: "v1.187.0", body: "## What's new\n\n- Kept through a stall.\n" }]));
    await refreshReleaseNotes();
    stubGlobal("fetch", stalledFetch);
    const timeouts = expireTimeouts();
    try {
        await refreshReleaseNotes();
        expect(timeouts.asked).toEqual([RELEASE_FETCH_TIMEOUT_MS]);
    } finally {
        timeouts.mockRestore();
    }
    expect(updateNotes("1.186.0")).toEqual(["Kept through a stall."]);
});

// The body the release pipeline's rollback leaves on a release it takes back: its reason on a line of its own, above
// the notes the release shipped with.
const WITHDRAWN_BODY = ["Withdrawn: it lost conversations on boot for some sandboxes", "", ...RELEASE_BODY.split("\n")].join("\n");

test("a withdrawn release is read though the rollback marked it a pre-release, and its notes are never offered", () => {
    const read = readReleases([
        { tag_name: "v1.189.0", body: "## What's new\n\n- Newest thing.\n" },
        { tag_name: "v1.188.0", body: WITHDRAWN_BODY, prerelease: true },
        { tag_name: "v1.187.0", body: "Withdrawn:\n\n## What's new\n\n- Taken back too.\n" },
        { tag_name: "v1.186.0", body: "## What's new\n\n- Beta thing.\n", prerelease: true },
        { tag_name: "v1.185.0", body: "Withdrawn: a draft is nobody's release", draft: true },
    ]);
    expect(read).toEqual({
        notes: [{ version: "1.189.0", notes: ["Newest thing."], breaking: [] }],
        withdrawn: [{ version: "1.188.0", reason: "it lost conversations on boot for some sandboxes" }, { version: "1.187.0" }],
    });
});

test("a sandbox running a withdrawn release is told so, and one on a standing release is not", async () => {
    stubGlobal("fetch", async () =>
        releasesResponse([
            { tag_name: "v1.189.0", body: "## What's new\n\n- Newest thing.\n" },
            { tag_name: "v1.188.0", body: WITHDRAWN_BODY, prerelease: true },
        ]),
    );
    await refreshReleaseNotes();
    expect(withdrawnRelease("1.188.0")).toEqual({ version: "1.188.0", reason: "it lost conversations on boot for some sandboxes" });
    expect(withdrawnRelease("1.189.0")).toBeUndefined();
    // Its notes are no update notes, whoever is behind it.
    expect(updateNotes("1.187.0")).toEqual(["Newest thing."]);
});
