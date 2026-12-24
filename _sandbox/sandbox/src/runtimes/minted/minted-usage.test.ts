import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups } from "@intentic/sandbox-contract/models/plan-pools";
import { createLogger } from "../../logger.js";
import type { Services } from "../../composition.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomService, RefreshOptions } from "../../usage/headroom.js";
import { mintedAccountDoor } from "./minted-accounts.js";
import type { MintedCredential, MintedLoginDriver } from "./minted-login.js";
import { mintedSliceFake } from "./minted-provider.testing.js";
import { mintedHeadroom } from "./minted-usage.js";

// Which minted accounts can be asked what they have left, with what and where; and the row that shows the answer.

const watch: AnswerWatch = { observe: () => {}, disagree: () => {}, omits: () => {} };

const ZAI_ANSWER = { code: 200, success: true, data: { limits: [{ type: "CREDIT_LIMIT", unit: 6, number: 1, percentage: 28 }] } };
const META_ANSWER = { api_key: "LLM|key", subs_usage: { weekly: { used_percent: 61 }, window: { used_percent: 34, window_duration_mins: 300 } } };

const vendors = () => {
    const asked: string[] = [];
    // SAFETY: the readers pass a URL string and an init, and read only the answer's status and body.
    const fetchFn = (async (url: string, init?: RequestInit) => {
        asked.push(`${url} ${new Headers(init?.headers).get("authorization") ?? "with nothing"}`);
        return Response.json(url.includes("meta") ? META_ANSWER : ZAI_ANSWER);
    }) as unknown as typeof fetch;
    return { asked, fetchFn };
};

test("a Z.ai account is asked with its key on its own estate, and a Meta one with its sign-in's token", async () => {
    const slice = mintedSliceFake();
    const { asked, fetchFn } = vendors();
    const meta = await slice.minted.meta.store.connect({ apiKey: "LLM|key", variant: "meta", signInToken: "dca:token" });
    const international = await slice.minted.zai.store.connect({ apiKey: "zai-key", variant: "zai" });
    const mainland = await slice.minted.zai.store.connect({ apiKey: "cn-key", variant: "bigmodel" });
    const targets = await mintedHeadroom(slice, watch, fetchFn).targets();
    expect(targets.map(({ key, provider }) => [key, provider])).toEqual([
        [meta.id, "meta"],
        [international.id, "zai"],
        [mainland.id, "zai"],
    ]);
    const readings = await Promise.all(targets.map((target) => target.read()));
    expect(readings.map(({ groups }) => groups.flatMap((group) => group.windows.map((window) => [window.id, window.utilization])))).toEqual([
        [
            ["plan:7d", 61],
            ["plan:5h", 34],
        ],
        [["plan:7d", 28]],
        [["plan:7d", 28]],
    ]);
    expect(asked).toEqual([
        "https://api.meta.ai/muse-code/key Bearer dca:token",
        "https://api.z.ai/api/monitor/usage/quota/limit zai-key",
        "https://open.bigmodel.cn/api/monitor/usage/quota/limit cn-key",
    ]);
});

// Meta tells its key nothing, so asking with it would only fail; the account's own turns say what it has left.
test("a Meta account holding only its key is not asked, nor one of an estate its provider no longer has", async () => {
    const slice = mintedSliceFake();
    await slice.minted.meta.store.connect({ apiKey: "LLM|key", variant: "meta" });
    await slice.minted.zai.store.connect({ apiKey: "zai-key", variant: "retired" });
    expect(await mintedHeadroom(slice, watch).targets()).toEqual([]);
});

describe("the account door", () => {
    const usage: AccountUsage = { measuredAt: 1, groups: allowanceGroups([{ group: { id: "plan", gates: "all" }, periodSeconds: 604_800, utilization: 28 }]) };
    // `signedIn` is what the sign-in brings back; the door is Z.ai's whichever vendor's shape that is.
    const doorOn = (signedIn: MintedCredential = { apiKey: "zai-key" }) => {
        const { minted } = mintedSliceFake();
        const refreshed: (RefreshOptions | undefined)[] = [];
        const readings: Record<string, AccountUsage> = {};
        const login: MintedLoginDriver = async () => ({ url: "https://z.ai", code: "", state: "", expiresAt: Date.now() + 60_000, settle: async () => signedIn });
        const door = mintedAccountDoor("zai")({
            minted: { ...minted, zai: { ...minted.zai, login } },
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => readings }),
            headroom: unstubbed<HeadroomService>("headroom", {
                refresh: async (options) => void refreshed.push(options),
                record: async (_provider, account, reading) => void (readings[account] = reading),
            }),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {}),
            hostHub: unstubbed<Services["hostHub"]>("hostHub", {}),
            webextHub: unstubbed<Services["webextHub"]>("webextHub", {}),
            logger: createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" }),
        });
        // Signs in and waits for the account to land, and for what the door does as it does.
        const signIn = async (): Promise<string> => {
            const { handshake } = await door.start(undefined);
            await waitFor(() => expect(door.status?.(handshake).status).toBe("ok"));
            return (await minted.zai.store.list())[0]?.id ?? "nobody";
        };
        return { minted, refreshed, readings, door, signIn };
    };

    test("a row carries its account's last reading, and only a forced list asks for a new one", async () => {
        const { minted, refreshed, readings, door } = doorOn();
        const read = await minted.zai.store.connect({ apiKey: "one", variant: "zai" });
        const unread = await minted.zai.store.connect({ apiKey: "two", variant: "zai" });
        readings[read.id] = usage;
        expect(await door.list(false)).toEqual([{ ...read, usage }, unread]);
        expect(refreshed).toEqual([]);
        await door.list(true);
        expect(refreshed).toMatchObject([{ scope: { providers: ["zai"] }, maxAgeMs: 0, watched: true }]);
    });

    test("an account just signed in is read at once", async () => {
        const { refreshed, signIn } = doorOn();
        const account = await signIn();
        expect(refreshed).toMatchObject([{ scope: { providers: ["zai"], account }, maxAgeMs: 0, watched: true }]);
    });

    // Meta's key endpoint refuses a second ask so soon after the sign-in's own.
    test("one whose sign-in brought its figures is filed with them and not asked again, whether or not it named any", async () => {
        const brought = doorOn({ apiKey: "key", allowance: usage.groups });
        const account = await brought.signIn();
        expect(brought.readings[account]?.groups).toEqual(usage.groups);
        expect(brought.refreshed).toEqual([]);
        const idle = doorOn({ apiKey: "key", allowance: [] });
        await idle.signIn();
        expect([idle.readings, idle.refreshed]).toEqual([{}, []]);
    });
});
