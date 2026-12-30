import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueOnFile } from "@intentic/base/fs";
import { ManifestUnreadableError } from "../../store/json-file.js";
import { ControlTokensUnreadableError, fileControlTokens } from "./control-tokens.js";

const storePath = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), "control-")), "control-tokens.json");

test("mint returns the raw token once and persists only its hash", async () => {
    const path = await storePath();
    const store = fileControlTokens(path);
    const { token } = await store.mint("zed on laptop", "editor");
    expect(token.startsWith("ict_")).toBe(true);
    const raw = await readFile(path, "utf8");
    expect(raw.includes(token)).toBe(false);
    expect(await store.resolve(token)).toEqual({ id: expect.any(String), label: "zed on laptop", scope: "editor" });
    expect(await store.resolve("ict_not-the-token")).toBeUndefined();
    expect(await store.resolve("")).toBeUndefined();
});

test("resolve answers with the scope and label the token was minted at, per token", async () => {
    const store = fileControlTokens(await storePath());
    const editor = await store.mint("zed", "editor");
    const ci = await store.mint("github actions", "drive", { createdBy: "owner@example.com" });
    expect((await store.resolve(editor.token))?.scope).toBe("editor");
    expect(await store.resolve(ci.token)).toEqual({ id: ci.id, label: "github actions", scope: "drive", createdBy: "owner@example.com" });
});

test("an expired token resolves to nothing, and its row still lists so the owner can see and revoke it", async () => {
    const store = fileControlTokens(await storePath());
    const now = Date.parse("2026-09-06T12:00:00Z");
    const { id, token } = await store.mint("nightly", "read", { expiresAt: now + 1_000 });
    expect((await store.resolve(token, now))?.id).toBe(id);
    expect(await store.resolve(token, now + 1_000)).toBeUndefined();
    expect((await store.list()).map((entry) => entry.id)).toEqual([id]);
});

test("touch marks the last use once a minute, never per request", async () => {
    const store = fileControlTokens(await storePath());
    const { id } = await store.mint("zed", "editor");
    const first = Date.parse("2026-09-06T12:00:00Z");
    await store.touch(id, first);
    await store.touch(id, first + 30_000);
    expect((await store.list())[0]?.lastUsedAt).toBe(first);
    await store.touch(id, first + 60_000);
    expect((await store.list())[0]?.lastUsedAt).toBe(first + 60_000);
    // A token revoked between authorize and touch writes nothing and throws nothing.
    await store.touch("gone", first);
});

test("list echoes every field but the hash; revoke takes effect immediately", async () => {
    const store = fileControlTokens(await storePath());
    const { id, token } = await store.mint("zed", "editor", { createdBy: "owner@example.com", expiresAt: 4_102_444_800_000 });
    const listed = await store.list();
    expect(listed).toEqual([
        { id, label: "zed", scope: "editor", createdAt: expect.any(Number), createdBy: "owner@example.com", expiresAt: 4_102_444_800_000 },
    ]);
    expect(await store.revoke(id)).toBe(true);
    expect(await store.resolve(token)).toBeUndefined();
    expect(await store.revoke(id)).toBe(false);
});

test("a token revoked while its last use is being written stays revoked", async () => {
    const path = await storePath();
    const store = fileControlTokens(path);
    const { id, token } = await store.mint("zed", "editor");
    const gate = Promise.withResolvers<void>();
    void queueOnFile(path, () => gate.promise);
    const touched = store.touch(id);
    const revoked = store.revoke(id);
    gate.resolve();
    expect(await revoked).toBe(true);
    await touched;
    expect(await store.resolve(token)).toBeUndefined();
    expect(await store.list()).toEqual([]);
});

// A token file this build cannot read says nothing about any token in it. Resolving through its empty fallback answered
// every holder 401, and the next mint set the file aside, revoking every other token at once.
test("a token file this build cannot read is unknowable, not empty: resolve throws and a mint or revoke is refused", async () => {
    const path = await storePath();
    const store = fileControlTokens(path);
    const { id, token } = await store.mint("zed", "editor");
    await writeFile(path, "{ this is not json", "utf8");

    await expect(store.resolve(token)).rejects.toThrow(new ControlTokensUnreadableError("the file is not valid JSON"));
    await expect(store.mint("ci", "drive")).rejects.toBeInstanceOf(ManifestUnreadableError);
    await expect(store.revoke(id)).rejects.toBeInstanceOf(ManifestUnreadableError);
    expect(await readFile(path, "utf8")).toBe("{ this is not json");
    expect(existsSync(`${path}.corrupt`)).toBe(false);
    // The empty string never reaches the file, readable or not.
    expect(await store.resolve("")).toBeUndefined();
});
