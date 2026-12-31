import { orgSectionOfRoute } from "@intentic/sandbox-contract/policy/org-locks";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { CARRIED_ROUTES, createHeadersFor, filesRules } from "./files-grants.js";

test("what filesd is told to keep to itself is what the daemon keeps", () => {
    const { locked, unlocked, attachments } = filesRules();
    expect(locked.length).toBeGreaterThan(3);
    expect(locked.filter((path) => !isLockedWorkspacePath(path))).toEqual([]);
    expect([...unlocked, attachments].filter((path) => isLockedWorkspacePath(`${path}/below`))).toEqual([]);
});

// filesd knows nothing of an organisation's locks. One that comes to cover a file route turns filesd off for everybody, which
// this says before a release does.
test("no organisation's lock covers a route filesd serves", () => {
    expect(CARRIED_ROUTES.filter((route) => orgSectionOfRoute(route) !== undefined)).toEqual([]);
});

test("filesd's answers carry the fields the app puts on every one, asked for once a page", async () => {
    const asked: (string | null)[] = [];
    let status = 401;
    const headersFor = createHeadersFor((request) => {
        asked.push(request.headers.get("origin"));
        return new Response("{}", {
            status,
            headers: {
                "x-content-type-options": "nosniff",
                vary: "Origin, Accept-Encoding",
                "content-type": "application/json",
                "x-intentic-request-id": "one",
            },
        });
    });
    const fields = await headersFor("https://app", undefined);
    expect(fields.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: "vary", value: "Origin" },
        { name: "x-content-type-options", value: "nosniff" },
    ]);
    await headersFor("https://app", undefined);
    await headersFor(undefined, undefined);
    expect(asked).toEqual(["https://app", null]);
    // An app that answers nobody with a file, or falls over, is nobody to copy from.
    status = 200;
    await expect(headersFor("https://other", undefined)).rejects.toThrow("200");
});
