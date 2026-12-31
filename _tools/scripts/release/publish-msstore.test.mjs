// Pins the decisions publish-msstore.mjs makes before it touches the Microsoft Store: which refs are releases, which
// release a draft is carrying, what to do about a submission already in certification, and what the listing is told.
// The HTTP calls around them are the Store's to answer; these are the answers that would otherwise be found out by
// submitting the wrong thing to it.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    bulletsUnder,
    checksumFor,
    compareReleases,
    installerNameFor,
    isUnseenProduct,
    nextAction,
    releaseVersionOf,
    statusOf,
    storeCaller,
    submitDraft,
    versionOfPackageUrl,
    whatsNewFor,
} from "./publish-msstore.mjs";
import { repoRoot } from "../../constants/src/node.mjs";

const DOWNLOAD = "https://github.com/intentic/intentic/releases/download";

test("a tag is a release and a branch is not: the Store submits a release, not a ref", () => {
    assert.equal(releaseVersionOf("v1.249.0"), "1.249.0");
    assert.equal(releaseVersionOf("1.249.0"), "1.249.0");
    assert.equal(releaseVersionOf("v2.0.0-rc.1"), "2.0.0-rc.1");
    assert.equal(releaseVersionOf("main"), "");
    assert.equal(releaseVersionOf("1.249"), "");
    assert.equal(releaseVersionOf(undefined), "");
});

test("releases order by number, so a rerun of an old tag is recognisable", () => {
    assert.ok(compareReleases("1.249.0", "1.250.0") < 0);
    assert.ok(compareReleases("1.250.0", "1.249.0") > 0);
    assert.equal(compareReleases("1.249.0", "1.249.0"), 0);
    assert.ok(compareReleases("1.9.0", "1.10.0") < 0);
});

test("the release a draft carries is read back out of its package URL", () => {
    assert.equal(versionOfPackageUrl(`https://intentic.dev/releases/v1.474.0/Intentic-1.474.0-x64-setup.exe`), "1.474.0");
    assert.equal(versionOfPackageUrl(`${DOWNLOAD}/v1.249.0/Intentic-1.249.0-x64-setup.exe`), "1.249.0");
    assert.equal(versionOfPackageUrl(`${DOWNLOAD}/v2.0.0-rc.1/Intentic-2.0.0-rc.1-x64-setup.exe`), "2.0.0-rc.1");
    // The vanity path always resolves to the newest release, which is why it must never be a package URL.
    assert.equal(versionOfPackageUrl("https://intentic.dev/desktop/windows"), "");
    assert.equal(versionOfPackageUrl(undefined), "");
});

test("the Store is given its own installer, the one with WebView2 inside", () => {
    const name = installerNameFor(repoRoot(import.meta.url), "1.476.0");
    assert.equal(name, "Intentic-1.476.0-x64-store-setup.exe");
    assert.equal(versionOfPackageUrl(`https://intentic.dev/releases/v1.476.0/${name}`), "1.476.0");
});

test("an ordinary release stages its package and submits", () => {
    assert.equal(nextAction({ version: "1.250.0", staged: false, draftVersion: "1.249.0", ongoing: "" }), "stage");
});

test("a draft already pointing at this release is finished rather than restaged", () => {
    assert.equal(nextAction({ version: "1.250.0", staged: true, draftVersion: "1.250.0", ongoing: "" }), "submit");
});

test("this release already in certification is done, not resubmitted", () => {
    assert.equal(nextAction({ version: "1.250.0", staged: true, draftVersion: "1.250.0", ongoing: "s-1" }), "done");
});

test("another release in certification defers this one: the draft cannot be touched", () => {
    assert.equal(nextAction({ version: "1.250.0", staged: false, draftVersion: "1.249.0", ongoing: "s-1" }), "defer");
});

test("a draft past this release refuses it: an old tag must not walk the Store backwards", () => {
    assert.equal(nextAction({ version: "1.249.0", staged: false, draftVersion: "1.250.0", ongoing: "" }), "refuse");
    assert.equal(nextAction({ version: "1.249.0", staged: false, draftVersion: "1.250.0", ongoing: "s-1" }), "refuse");
});

test("an empty listing is staged, not refused: a product with no package yet has no draft version", () => {
    assert.equal(nextAction({ version: "1.250.0", staged: false, draftVersion: "", ongoing: "" }), "stage");
});

test("a product the API cannot see before its first submission is told apart from every other refusal", () => {
    const reason =
        "submission: Unable to Get Draft Product Package Data for ProductId: 5504a98b - No Product Found with Product Id present in API Request";
    assert.equal(isUnseenProduct({ status: 404, reason }), true);
    assert.equal(isUnseenProduct({ status: 404, reason: "submission: not found" }), false);
    assert.equal(isUnseenProduct({ status: 401, reason }), false);
    assert.equal(isUnseenProduct(new Error("fetch failed")), false);
});

test("a package being scanned or a submission in certification is a state, and any other refusal of the status stops the run", async (t) => {
    const answers = (envelope) => t.mock.method(globalThis, "fetch", async () => Response.json(envelope));
    const store = storeCaller("token", "seller");
    const notReady = { code: "error", target: "packages", message: "Package Module is not in Ready Status." };
    const scanning = { code: "warning", target: "packages", message: "Package Upload Status for Current Request - InProcessing" };

    answers({ isSuccess: false, errors: [scanning, notReady], responseData: { isReady: false, ongoingSubmissionId: "7" } });
    assert.deepEqual(await statusOf(store, "/p"), { isReady: false, ongoingSubmissionId: "7" });
    answers({ isSuccess: false, errors: [notReady] });
    assert.deepEqual(await statusOf(store, "/p"), { isReady: false });

    // Verbatim from the run of 1.497.0, while 1.496.0 was in certification.
    const message = "Product already has One Active Submission In-Progress. SubmissionId: 1152921505702896050";
    const inFlight = { isReady: false, ongoingSubmissionId: "1152921505702896050" };
    answers({ isSuccess: false, errors: [{ code: "error", target: "submission", message }], responseData: inFlight });
    assert.deepEqual(await statusOf(store, "/p"), inFlight);

    answers({ isSuccess: false, errors: [notReady, { code: "error", target: "listings", message: "A logo is missing." }] });
    await assert.rejects(statusOf(store, "/p"), /A logo is missing/);
    answers({ isSuccess: false, errors: [] });
    await assert.rejects(statusOf(store, "/p"), /refused \(200\)/);

    answers({ isSuccess: true, errors: [], responseData: { isReady: true } });
    assert.deepEqual(await statusOf(store, "/p"), { isReady: true });
});

test("a submission's status is read from the Store's own path, and an unreadable one does not fail the release", async () => {
    const run = { product: "/submission/v1/product/p", version: "1.496.0", dashboardUrl: "https://example.test" };
    const calls = [];
    const store = (status) => async (method, path) => {
        calls.push(`${method} ${path}`);
        return method === "POST" ? { submissionId: "7", pollingUrl: "submission/v1/product/p/submission/7/status" } : await status();
    };
    await submitDraft(
        store(async () => ({ publishingStatus: "INPROGRESS" })),
        run,
    );
    assert.deepEqual(calls, ["POST /submission/v1/product/p/submit", "GET /submission/v1/product/p/submission/7/status"]);
    await submitDraft(
        store(async () => {
            throw new Error("fetch failed");
        }),
        run,
    );
    await assert.rejects(
        submitDraft(
            store(async () => ({ hasFailed: true, publishingStatus: "FAILED" })),
            run,
        ),
        /as failed/,
    );
});

test("bullets are read from under one heading and stop at the next", () => {
    const body = ["## What's new", "- one", "- two", "", "## Breaking changes", "- three", "## Internal", "- four"].join("\n");
    assert.deepEqual(bulletsUnder(body, "What's new"), ["one", "two"]);
    assert.deepEqual(bulletsUnder(body, "Breaking changes"), ["three"]);
    assert.deepEqual(bulletsUnder(body, "Nothing here"), []);
});

test("what's new leads with breaking changes and always ends with the release notes link", () => {
    const body = ["## What's new", "- a new screen", "", "## Breaking changes", "- the old flag is gone"].join("\n");
    const notes = whatsNewFor(body, "https://example.test/v1");
    assert.deepEqual(notes.split("\n"), ["• Breaking: the old flag is gone", "• a new screen", "Full release notes: https://example.test/v1"]);
});

test("a release with no user-facing notes still points at its notes", () => {
    assert.equal(whatsNewFor("", "https://example.test/v1"), "Full release notes: https://example.test/v1");
});

test("an overlong release loses bullets, never the link: the Store caps this field at 1500", () => {
    const body = ["## What's new", ...Array.from({ length: 200 }, (_, index) => `- ${"x".repeat(60)} ${index}`)].join("\n");
    const notes = whatsNewFor(body, "https://example.test/v1");
    assert.ok(notes.length <= 1500, `${notes.length} characters is over the Store's cap`);
    assert.ok(notes.endsWith("Full release notes: https://example.test/v1"));
    assert.ok(notes.split("\n").length > 2, "bullets that fit are kept");
});

test("the release's own checksum is found for the artifact being submitted", () => {
    const sums = ["abc123  ./Intentic-1.249.0-x86_64.AppImage", "def456  ./Intentic-1.249.0-x64-setup.exe", "0f0f0f  ./SHA256SUMS"].join("\n");
    assert.equal(checksumFor(sums, "Intentic-1.249.0-x64-setup.exe"), "def456");
    assert.equal(checksumFor(sums, "Intentic-1.250.0-x64-setup.exe"), undefined);
    assert.equal(checksumFor("beef01 *Intentic-1.249.0-x64-setup.exe", "Intentic-1.249.0-x64-setup.exe"), "beef01");
});
