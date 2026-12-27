import { join } from "node:path";
import pino from "pino";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { fileDevinStore } from "../../runtimes/devin/accounts/devin-credentials.js";
import { aiAccountKind } from "./ai-account-kind.js";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack } from "./kinds.testing.js";

afterEach(removeSandboxes);

const CLAUDE: OauthAccount = { id: "local-id", label: "Work", email: "ann@example.com", organization: "Shop", connectedAt: 1 };

const signedIn = async (claude: readonly OauthAccount[] = []) => {
    const sandbox = await sandboxAt();
    const { services } = sandbox;
    const devinStore = fileDevinStore(join(sandbox.dir, "auth", "devin"), pino({ level: "silent" }));
    const deps = {
        secretMarks: services.secretMarks,
        logger: services.logger,
        cursorStore: services.cursorStore,
        devinStore,
        devinModels: { ...services.devinModels, forget: () => {} },
        minted: services.minted,
        headroom: { ...services.headroom, clear: async () => {} },
        providerRefusals: { ...services.providerRefusals, drop: async () => true },
        providerAccounts: async (provider: string): Promise<readonly OauthAccount[]> =>
            provider === "claude"
                ? claude
                : provider === "devin"
                  ? await devinStore.list()
                  : provider === "zai"
                    ? await services.minted.zai.store.list()
                    : [],
    };
    return { sandbox, deps, kind: aiAccountKind(deps) };
};

const DEVIN = "ai-account:devin:ann@example.com";

test("an account on a key arrives whole, once however often it is placed, and undoing puts the key that was here back", async () => {
    const [from, to] = [await signedIn(), await signedIn()];
    await from.deps.devinStore.write({ id: "there", label: "Their name", email: "ann@example.com", apiKey: "theirs", connectedAt: 1 });
    const fresh = await carry(from.kind, { kind: to.kind, at: to.sandbox }, DEVIN);
    expect(await fresh.again()).toEqual(fresh.placed);
    expect((await to.deps.devinStore.list()).length).toBe(1);
    expect(stateOf((await itemOf(from.kind, DEVIN))!, await itemOf(to.kind, DEVIN))).toBe("same");
    await takeBack(to.kind, DEVIN, fresh.placed);
    expect(await to.deps.devinStore.list()).toEqual([]);

    await to.deps.devinStore.write({ id: "here", label: "My name", email: "Ann@example.com", apiKey: "ours", connectedAt: 2 });
    expect(stateOf((await itemOf(from.kind, DEVIN))!, await itemOf(to.kind, DEVIN))).toBe("changed");
    const over = await carry(from.kind, { kind: to.kind, at: to.sandbox }, DEVIN, { job: "second" });
    expect(await to.deps.devinStore.read("here")).toMatchObject({ apiKey: "theirs", label: "My name" });
    expect(JSON.stringify(over.placed)).not.toContain("ours");
    await takeBack(to.kind, DEVIN, over.placed);
    expect(await to.deps.devinStore.read("here")).toMatchObject({ apiKey: "ours", label: "My name" });
});

test("a key nobody signed in for is not doubled by a second run, and does not go without credentials", async () => {
    const [from, to] = [await signedIn(), await signedIn()];
    await from.deps.minted.zai.store.connect({ apiKey: "theirs", variant: "international" });
    await to.deps.minted.zai.store.connect({ apiKey: "ours", variant: "international" });
    const id = (await from.kind.list(LISTING)).find((item) => item.id.startsWith("ai-account:zai:"))!.id;
    await expect(from.kind.pack(id, { credentials: false, signal: new AbortController().signal })).rejects.toThrow(
        "only when keys and passwords may",
    );
    const { placed, again } = await carry(from.kind, { kind: to.kind, at: to.sandbox }, id);
    await again();
    expect((await to.deps.minted.zai.store.credentials()).map((account) => account.apiKey)).toEqual(["theirs"]);
    await takeBack(to.kind, id, placed);
    expect((await to.deps.minted.zai.store.credentials()).map((account) => account.apiKey)).toEqual(["ours"]);
});

test("a sign-in its provider renews brings who it is and nothing else", async () => {
    const [from, to] = [await signedIn([CLAUDE]), await signedIn()];
    const id = "ai-account:claude:ann@example.com/Shop";
    expect(await itemOf(from.kind, id)).toMatchObject({ label: "Work", signInAgain: true, credentials: false });
    const { placed } = await carry(from.kind, { kind: to.kind, at: to.sandbox }, id, { credentials: false });
    expect(placed).toEqual({ next: { kind: "sign-in", note: "Sign in to Claude as ann@example.com." } });
    const both = await signedIn([{ ...CLAUDE, id: "another-id", label: "Mine", connectedAt: 9 }]);
    expect(stateOf((await itemOf(from.kind, id))!, await itemOf(both.kind, id))).toBe("same");
});
