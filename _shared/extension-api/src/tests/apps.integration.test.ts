import type { AppsHandlers } from "../apps.js";
import type { ExtensionCaller } from "../server.js";
import { type FakeExtension, fakeExtensionApi } from "../testing.js";

// An app source (`api.apps.serve`) answers the Apps view through the fake as through the backend host's door
// (apps.ts): each op reaches its handler, a throw or a left-out op is `{ error }` in the owner's words, an answer that is
// not one is refused rather than passed on, and serving without the manifest's declaration throws.

const opened: FakeExtension[] = [];
const fake = async (declared: boolean): Promise<FakeExtension> => {
    const made = await fakeExtensionApi({
        manifest: { publisher: "acme", name: "wine", contributes: declared ? { appSources: { label: "Windows apps" } } : {} },
    });
    opened.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(opened.splice(0).map((each) => each.dispose()));
});

const MARK = { color: "#5865f2" };
const JOB = { id: "job-1", op: "install", place: "sandbox", source: "acme.wine", listing: "discord", name: "Discord", mark: MARK, phase: "queued", startedAt: "2026-12-21T12:00:00.000Z", updatedAt: "2026-12-21T12:00:00.000Z" } as const;

const handlers = (overrides: Partial<AppsHandlers> = {}): AppsHandlers => ({
    state: () => ({ listings: [{ id: "discord", name: "Discord", summary: "Chat", category: "chat", mark: MARK, builds: ["windows"] }] }),
    install: () => JOB,
    open: () => ({ opens: "browsers", window: "0x1" }),
    remove: () => ({ ...JOB, op: "remove" }),
    cancel: () => {},
    ...overrides,
});

test("each op reaches its handler, and what it answers is filled in the way the daemon reads it", async () => {
    const extension = await fake(true);
    extension.api.apps?.serve(handlers());
    const state = await extension.apps({ op: "state", places: [{ place: "sandbox", label: "This sandbox", os: "linux", online: true }] });
    expect(state).toEqual({
        state: {
            listings: [{ id: "discord", name: "Discord", summary: "Chat", category: "chat", mark: MARK, builds: ["windows"], packages: {} }],
            fits: [],
            installed: [],
            jobs: [],
        },
    });
    expect(await extension.apps({ op: "install", input: { listing: "discord", place: "sandbox", source: "acme.wine", build: "windows" } })).toEqual({
        job: { ...JOB, fixable: false },
    });
    expect(await extension.apps({ op: "open", input: { key: "acme.wine:discord" } })).toEqual({ opened: { opens: "browsers", window: "0x1" } });
    expect(await extension.apps({ op: "cancel", input: { id: "job-1", source: "acme.wine" } })).toEqual({ ok: true });
});

test("a throw, an op it leaves out and an answer that is not one each come back as { error }", async () => {
    const extension = await fake(true);
    extension.api.apps?.serve(
        handlers({
            install: () => {
                throw new Error("The installer could not be downloaded.");
            },
            // An extension's code is JavaScript: what it hands back is read, not trusted to its type.
            open: () => JSON.parse('{"opens":"teleport"}'),
        }),
    );
    expect(await extension.apps({ op: "install", input: { listing: "discord", place: "sandbox", source: "acme.wine", build: "windows" } })).toEqual({
        error: "The installer could not be downloaded.",
    });
    expect(await extension.apps({ op: "installFile", input: { place: "sandbox", path: "Downloads/setup.exe" } })).toEqual({ error: "It installs nothing from a file." });
    expect(await extension.apps({ op: "fix", input: { key: "acme.wine:discord" } })).toEqual({ error: "It starts no agent on its own." });
    expect(await extension.apps({ op: "open", input: { key: "acme.wine:discord" } })).toEqual({ error: 'Its answer to "open" was not one the Apps view reads.' });
    // No lift of its own: the daemon's answer stands, which asks for nothing.
    expect(await extension.apps({ op: "lift", input: { source: "acme.wine", place: "sandbox", lift: { kind: "capability", what: "gpu" } } })).toEqual({ lifted: {} });
});

test("Fix is told who pressed, and nothing else is", async () => {
    const extension = await fake(true);
    const callers: (string | undefined)[] = [];
    const heard = (caller: ExtensionCaller | undefined): void => void callers.push(caller?.kind === "person" ? caller.email : caller?.kind);
    extension.api.apps?.serve(
        handlers({
            cancel: (_input, { caller }) => heard(caller),
            fix: (_input, { caller }) => {
                heard(caller);
                return { conversation: "app-fix-1" };
            },
        }),
    );
    const fix = { op: "fix", input: { key: "acme.wine:discord" } } as const;
    expect(await extension.apps(fix)).toEqual({ fix: { conversation: "app-fix-1" } });
    await extension.apps(fix, undefined, { kind: "person", email: "guest@example.com", tier: "writer" });
    await extension.apps({ op: "cancel", input: { id: "job-1", source: "acme.wine" } });
    expect(callers).toEqual(["owner@example.com", "guest@example.com", undefined]);
});

test("serving apps without declaring an app source throws, and handlers disposed are no longer served", async () => {
    const undeclared = await fake(false);
    expect(() => undeclared.api.apps?.serve(handlers())).toThrow(/without declaring an app source/);
    const extension = await fake(true);
    const served = extension.api.apps?.serve(handlers());
    served?.dispose();
    await expect(extension.apps({ op: "state", places: [] })).rejects.toThrow(/serves no apps/);
});
