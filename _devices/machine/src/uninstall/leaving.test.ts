import { refusedFetchError } from "@intentic/testing/real-failures";
import { leavingReason, tellLeaving } from "./leaving.js";

/* What an uninstall tells each sandbox before it unlinks: what started it, and only as long as a sandbox answers fast. */

test("the reason ic uninstall gives is said verbatim, else the command and the program that ran it", () => {
    const by = "ic uninstall, choice Remove everything, started from the desktop app's Uninstall";
    expect(leavingReason("intentic-machine uninstall", { INTENTIC_UNINSTALL_BY: ` ${by} ` }, () => "bash")).toBe(by);
    expect(leavingReason("intentic-machine uninstall", {}, () => "bash")).toBe("intentic-machine uninstall was run on this computer (from bash)");
    expect(leavingReason("intentic-machine device uninstall", { INTENTIC_UNINSTALL_BY: "  " }, () => undefined)).toBe(
        "intentic-machine device uninstall was run on this computer",
    );
    expect(leavingReason("intentic-machine uninstall", { INTENTIC_UNINSTALL_BY: "x".repeat(900) })).toHaveLength(500);
});

test("every linked sandbox is told on its own link token, with what goes and why", async () => {
    const asked: { url: string; auth: string | null; body: unknown }[] = [];
    const post = async (url: string, init: RequestInit) => {
        asked.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
        return new Response(null, { status: 202 });
    };
    const left = { removing: "agent", reason: "intentic-machine uninstall was run on this computer" } as const;
    const unheard = await tellLeaving(
        [
            { sandboxUrl: "https://alpha.intentic.dev/", token: "iht_a" },
            { sandboxUrl: "https://beta.intentic.dev", token: "iht_b" },
        ],
        left,
        { post },
    );
    expect(unheard).toEqual([]);
    expect(asked).toEqual([
        { url: "https://alpha.intentic.dev/system/hosts/leaving", auth: "Bearer iht_a", body: left },
        { url: "https://beta.intentic.dev/system/hosts/leaving", auth: "Bearer iht_b", body: left },
    ]);
});

test("a sandbox that is down, refuses or never answers costs the uninstall its timeout and nothing more", async () => {
    const refused = await refusedFetchError();
    const post = async (url: string, init: RequestInit) => {
        if (url.includes("down")) {
            throw refused;
        }
        if (url.includes("refuses")) {
            return new Response(null, { status: 401 });
        }
        // Hangs until the timeout aborts it.
        return await new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    };
    const unheard = await tellLeaving(
        ["https://down.example", "https://refuses.example", "https://slow.example"].map((sandboxUrl) => ({ sandboxUrl, token: "t" })),
        { removing: "link", reason: "r" },
        { post, timeoutMs: 50 },
    );
    expect(unheard).toEqual(["https://down.example", "https://refuses.example", "https://slow.example"]);
});
