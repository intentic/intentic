import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GROK_BUILD } from "./grok-build-cli.js";

/* What Grok Build's home and its launches say about lending its sign-in to a runner. The shapes are 1.0.116's own. */

const home = mkdtempSync(join(tmpdir(), "grok-build-home-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const { lending } = GROK_BUILD;
if (lending === undefined) {
    throw new Error("Grok Build lends its sign-in");
}
const holding = async (document: string) => {
    writeFileSync(join(home, "auth.json"), document);
    return await lending.held(home);
};

const ENTRY = { key: "access-1", auth_mode: "oidc", create_time: "2026-12-27T12:00:00Z", refresh_token: "refresh-1", expires_at: "2026-12-27T18:00:00.123456789Z", oidc_issuer: "https://auth.x.ai", email: "a@example.com" };

test("reads the access token, its end and its issuer out of the home, and never the refresh token", async () => {
    const held = await holding(JSON.stringify({ "https://auth.x.ai::client": ENTRY }));
    expect(held).toEqual({ token: "access-1", expiresAt: Date.parse("2026-12-27T18:00:00.123Z"), issuer: "https://auth.x.ai" });
});

test("takes the sign-in that lasts longest where an older one is still filed", async () => {
    const older = { ...ENTRY, key: "access-0", expires_at: "2026-12-01T00:00:00Z" };
    expect((await holding(JSON.stringify({ legacy: older, "https://auth.x.ai::client": ENTRY, odd: 7 })))?.token).toBe("access-1");
});

// What the CLI leaves once xAI turned the refresh token down for good, and what a home nobody signed in to holds.
test.each([["an empty document", "{}"], ["a file of another shape", "[]"], ["no JSON at all", "signed out"]])("holds nothing in %s", async (_what, document) => {
    expect(await holding(document)).toBeUndefined();
});

test("holds nothing where the home has no file", async () => {
    expect(await lending.held(join(home, "nowhere"))).toBeUndefined();
});

test("renews by counting a token as over a little before its end, however much that has left", () => {
    expect(lending.renewal("/opt/grok", "/home/a", 3_600_000)).toEqual({ argv: ["/opt/grok", "agent", "--no-leader", "stdio"], env: { GROK_HOME: "/home/a", GROK_DISABLE_AUTOUPDATER: "1", GROK_AUTH_EARLY_INVALIDATION_SECS: "3605" } });
    expect(lending.renewal("/opt/grok", "/home/a", -90_000).env["GROK_AUTH_EARLY_INVALIDATION_SECS"]).toBe("5");
});

test("on a runner the same launch is given a command for its tokens, and signs in over the protocol", () => {
    const launch = GROK_BUILD.launch("/opt/grok", "/home/a");
    expect(lending.borrowed(launch, "ask-the-sandbox")).toEqual({ ...launch, env: { ...launch.env, GROK_AUTH_PROVIDER_COMMAND: "ask-the-sandbox" }, authenticate: { meta: {} } });
});
