import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { waitFor } from "@intentic/testing/bun";
import { createApp } from "../app.js";
import { testConfig } from "../env.config.testing.js";
import { clientFor, errorCode, proven, rejectForbidden } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { createLogger } from "../logger.js";
import type { OrgAskSend } from "../system/org-policy-fetch.js";
import { fileOrgJoined } from "./org-ownership.js";
import { createOrgPolicyHolder, type OrgPolicyAsk, type OrgPolicyFetch } from "./org-policy.js";

/* ASKING THE ORGANISATION AND HEARING ITS ANSWER: the ask a daemon holds open so an admin's answer arrives at once, the
 * section an answer opens and closes again, and the two routes a person reaches their organisation through. */

const IT = "it@gmina.test";
const CLERK = "clerk@gmina.test";
const base: OrgPolicy = { orgId: "org-1", orgName: "Urząd Gminy", version: 3, sections: { secrets: "locked" }, admins: [IT], owner: IT };

const root = () => mkdtempSync(join(tmpdir(), "org-asks-"));
const until = (holds: () => boolean): Promise<void> => waitFor(() => expect(holds()).toBe(true), { interval: 5 });

// A platform that answers the first ask at once and holds every later one until `move` or the ask's own end.
const platform = (first: { readonly policy: OrgPolicy | null; readonly tag?: string }) => {
    const said: OrgPolicyAsk[] = [];
    let now = first;
    let wake: () => void = () => undefined;
    const fetch: OrgPolicyFetch = async (ask, signal) => {
        said.push(ask);
        if (ask.tag !== undefined && ask.tag === now.tag) {
            await new Promise<void>((resolve, reject) => {
                wake = resolve;
                signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            });
        }
        return now;
    };
    const move = (next: typeof first): void => {
        now = next;
        wake();
    };
    return { said, fetch, move };
};

const holderOf = (fetch: OrgPolicyFetch, joined = false) => createOrgPolicyHolder({ authRoot: root(), logger: createLogger(testConfig), fetch, joined: async () => joined });

test("a bound sandbox keeps one ask held open, and takes what an admin changes the moment it is changed", async () => {
    const { said, fetch, move } = platform({ policy: base, tag: "a" });
    const orgPolicy = holderOf(fetch, true);
    orgPolicy.start();
    try {
        await until(() => said.length === 2);
        expect(said).toEqual([{}, { applied: 3, joined: true, tag: "a", waitMs: 25_000 }]);
        move({ policy: { ...base, version: 4, sections: {} }, tag: "b" });
        await until(() => said.length === 3);
        expect(await orgPolicy.current()).toMatchObject({ version: 4, sections: {} });
        // And no more than one: nothing has moved since.
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(said).toHaveLength(3);
        // A refresh does not wait behind the ask being held, which this platform would hold for good. Its answer is one
        // whoever waits to hear from the platform goes on, though it says nothing new.
        const heard = orgPolicy.heard();
        await orgPolicy.refresh();
        await heard;
        expect(said[3]).toEqual({ applied: 4, joined: true });
    } finally {
        orgPolicy.stop();
    }
});

test("nothing spins: not a personal sandbox, an older platform, a hold that comes straight back, nor a platform that is down", async () => {
    // Waited for however slow the machine is, then watched a while longer, since one ask too many is what is looked for.
    const asksOnly = async (expected: number, fetch: (count: number) => Awaited<ReturnType<OrgPolicyFetch>>): Promise<void> => {
        let count = 0;
        const orgPolicy = holderOf(async () => fetch((count += 1)));
        orgPolicy.start();
        try {
            await until(() => count >= expected);
            await new Promise((resolve) => setTimeout(resolve, 60));
            expect(count).toBe(expected);
        } finally {
            orgPolicy.stop();
        }
    };
    await asksOnly(1, () => ({ policy: null }));
    await asksOnly(1, () => ({ policy: base }));
    await asksOnly(2, () => ({ policy: base, tag: "a" }));
    await asksOnly(2, (count) => (count === 1 ? { policy: base, tag: "a" } : undefined));
});

test("a sandbox added to an organisation is held to it as soon as anything here asks, and hears it live from then on", async () => {
    const { said, fetch, move } = platform({ policy: null });
    const orgPolicy = holderOf(fetch);
    orgPolicy.start();
    try {
        await until(() => said.length === 1 && !orgPolicy.waiting());
        move({ policy: base, tag: "a" });
        await orgPolicy.refresh();
        expect(await orgPolicy.current()).toMatchObject({ version: 3 });
        // The loop was resting for five minutes; it now holds an ask instead.
        await until(() => said.some(({ tag }) => tag === "a"));
    } finally {
        orgPolicy.stop();
    }
});

test("a section opened for a while opens for everyone here and closes by itself, listeners told of both", async () => {
    const orgPolicy = createOrgPolicyHolder({ authRoot: root(), logger: createLogger(testConfig) });
    const client = clientFor(createApp(services({ orgPolicy })));
    const heard: (string | undefined)[] = [];
    await orgPolicy.accept(base);
    orgPolicy.onChange((policy) => void heard.push(policy?.sections.secrets));
    await until(() => heard.length === 1);
    expect(await errorCode(client.secrets.set({ key: "API_KEY", value: "x" }))).toBe("FORBIDDEN");
    await orgPolicy.accept({ ...base, allowed: [{ section: "secrets", until: new Date(Date.now() + 250).toISOString() }] });
    expect(await client.secrets.set({ key: "API_KEY", value: "x" })).toEqual({ ok: true });
    await until(() => heard.length === 3);
    expect(heard).toEqual(["locked", "open", "locked"]);
    expect(await errorCode(client.secrets.set({ key: "API_KEY", value: "y" }))).toBe("FORBIDDEN");
    orgPolicy.stop();
});

// A sandbox as one signed-in person reaches it.
const reachedBy = async (email: string, tier: "owner" | "maintainer" | "viewer", orgAsk: OrgAskSend = async () => undefined) => {
    const history = root();
    const orgJoined = fileOrgJoined(history);
    const answers: { policy: OrgPolicy | null } = { policy: base };
    const orgPolicy = createOrgPolicyHolder({ authRoot: history, logger: createLogger(testConfig), fetch: async () => answers });
    await orgPolicy.accept(base);
    const caller = proven(email, tier);
    const auth = { authorize: async () => caller, authorizeOwner: tier === "owner" ? async () => undefined : rejectForbidden };
    const client = clientFor(createApp(services({ orgPolicy, orgJoined, orgAsk, auth })), { bearer: email });
    return { client, orgPolicy, orgJoined, answers };
};

test("an admin of the organisation changes what it holds as themselves; the same sandbox refuses everyone else", async () => {
    const admin = await reachedBy(IT, "maintainer");
    expect(await admin.client.secrets.set({ key: "API_KEY", value: "x" })).toEqual({ ok: true });
    expect(await admin.client.org.policy()).toMatchObject({ bound: true, admin: true, joined: false });
    const clerk = await reachedBy(CLERK, "owner");
    expect(await errorCode(clerk.client.secrets.set({ key: "API_KEY", value: "x" }))).toBe("FORBIDDEN");
    const state = await clerk.client.org.policy();
    expect(state).toMatchObject({ bound: true, admin: false });
    // Who the admins are is not everyone's to read here.
    expect(JSON.stringify(state)).not.toContain(IT);
});

test("a person asks to have a section opened, in their own name, and sees the ask; a stranger's is not shown them", async () => {
    const sent: unknown[] = [];
    const theirs = { section: "secrets", title: "Change secrets", at: "2026-12-26T10:00:00.000Z" } as const;
    const { client, answers } = await reachedBy(CLERK, "viewer", async (body) => {
        sent.push(body);
        answers.policy = { ...base, asks: [{ ...theirs, id: "1", by: CLERK }, { ...theirs, id: "2", by: "other@gmina.test" }] };
        return undefined;
    });
    const state = await client.org.ask({ section: "secrets", why: "the new supplier's key" });
    expect(sent).toEqual([{ ask: { section: "secrets", title: "Change secrets", by: CLERK, why: "the new supplier's key" } }]);
    expect(state.bound && state.policy.asks?.map(({ id }) => id)).toEqual(["1"]);
    // A section that is open already needs no asking.
    await client.org.ask({ section: "models" });
    expect(sent).toHaveLength(1);
});

test("an ask the platform would not take is said to have failed, with its reason", async () => {
    const { client } = await reachedBy(CLERK, "viewer", async () => ({ refused: "too many requests already wait for an answer" }));
    await expect(client.org.ask({ section: "secrets" })).rejects.toThrow("Urząd Gminy could not be asked: too many requests already wait for an answer");
});

test("only the owner lets the organisation in, by the organisation they were shown, and only one who is its admin", async () => {
    const owner = await reachedBy(IT, "owner");
    expect(await errorCode(owner.client.org.join({ orgId: "org-2" }))).toBe("CONFLICT");
    expect(await owner.client.org.join({ orgId: "org-1" })).toMatchObject({ joined: true });
    expect(await owner.orgJoined.to("org-1")).toBe(true);
    // Joining hands the ownership to whoever the organisation names, so an owner it does not know would lose it.
    const stranger = await reachedBy(CLERK, "owner");
    expect(await errorCode(stranger.client.org.join({ orgId: "org-1" }))).toBe("CONFLICT");
    const deputy = await reachedBy(IT, "maintainer");
    expect(await errorCode(deputy.client.org.join({ orgId: "org-1" }))).toBe("FORBIDDEN");
});
