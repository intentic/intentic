import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { S2sCopyAsk } from "@intentic/sandbox-contract/schemas/s2s";
import { type CopySandbox, copySandbox, ended, filed, jobWhen, planFrom, secretKind, thingKind } from "../engine.testing.js";
import type { CopyLink } from "../target/link.js";
import { type CopyOfferWord, readOfferWord } from "../words.js";
import { OFFER_MS } from "./offers.js";

// What the side copied from holds an asker to, asked by one that does not hold itself back.

const open: CopySandbox[] = [];
const sandbox = async (name: string): Promise<CopySandbox> => {
    const made = await copySandbox(name, { kinds: (held) => [secretKind(held), thingKind(held)] });
    open.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (held) => held.close()));
});

const offerFor = async (from: CopySandbox, to: CopySandbox, credentials: boolean): Promise<CopyOfferWord> => {
    const word = readOfferWord((await from.engine().offer(await to.engine().request(), credentials, undefined)).offer);
    if (word === undefined) {
        throw new Error("an offer that does not read");
    }
    return word;
};

const answer = async (link: CopyLink, ask: Exclude<S2sCopyAsk, { ask: "bytes" }>): Promise<unknown[]> => {
    const lines: unknown[] = [];
    for await (const line of link.lines(ask, AbortSignal.timeout(10_000))) {
        lines.push(line);
    }
    return lines;
};

test("credentials that were not offered do not leave, though they are asked for", async () => {
    const [from, to] = [await sandbox("source"), await sandbox("target")];
    from.secrets.set("KEY", "stays here");
    await filed(from.workspace, { "things/a/x": "1" });
    const link = await to.link(await offerFor(from, to, false));
    expect(await answer(link, { ask: "begin", job: "j", credentials: true, items: [{ id: "secret:KEY" }, { id: "files:a" }] })).toEqual([
        { begun: ["secret:KEY", "files:a"] },
    ]);
    await expect(answer(link, { ask: "pack", job: "j", id: "secret:KEY" })).rejects.toThrow("not offered");
    expect(await answer(link, { ask: "pack", job: "j", id: "files:a" })).toHaveLength(2);
    expect(JSON.stringify(await answer(link, { ask: "list" }))).not.toContain("stays here");
});

test("a copy reads the items it began with and nothing else, and nothing once it ended", async () => {
    const [from, to] = [await sandbox("source"), await sandbox("target")];
    from.secrets.set("KEY", "value");
    await filed(from.workspace, { "things/a/x": "1", "things/b/x": "1" });
    const link = await to.link(await offerFor(from, to, true));
    await expect(answer(link, { ask: "pack", job: "j", id: "files:a" })).rejects.toThrow("no longer lets");
    await answer(link, { ask: "begin", job: "j", credentials: false, items: [{ id: "files:a" }, { id: "secret:KEY" }, { id: "files:made-up" }] });
    await expect(answer(link, { ask: "pack", job: "j", id: "files:b" })).rejects.toThrow("not on the other sandbox");
    // Offered, and not taken by whoever pressed.
    await expect(answer(link, { ask: "pack", job: "j", id: "secret:KEY" })).rejects.toThrow("not offered");
    const [packed] = (await answer(link, { ask: "pack", job: "j", id: "files:a" })) as [{ pack: string }];
    const file = { n: 0, path: "x", size: 1, mtime: 0, mode: 0o600 };
    // Number 0 is the folder: nothing but a file of the index is ever read.
    await expect(link.take({ pack: packed.pack, tree: 0 }, [file], to.root, AbortSignal.timeout(10_000), () => undefined)).rejects.toThrow(
        "no such file",
    );
    await answer(link, { ask: "end", job: "j" });
    await expect(answer(link, { ask: "pack", job: "j", id: "files:a" })).rejects.toThrow("no longer lets");
});

test("an offer is for one sandbox's key, and for an hour", async () => {
    const [from, to, other] = [await sandbox("source"), await sandbox("target"), await sandbox("other")];
    const { offer } = await from.engine().offer(await to.engine().request(), true, undefined);
    await expect(other.engine().plan(offer, undefined)).rejects.toThrow("for another sandbox");
    // One that says the offer is its own.
    const word = readOfferWord(offer);
    const { fingerprint } = JSON.parse(Buffer.from(await other.engine().request(), "base64url").toString("utf8")) as { fingerprint: string };
    const stolen = await other.link({ ...(word as CopyOfferWord), for: fingerprint });
    await expect(answer(stolen, { ask: "list" })).rejects.toThrow("for another sandbox");

    expect((await to.engine().plan(offer, undefined)).items).toEqual([]);
    from.now = () => Date.now() + OFFER_MS + 1000;
    to.now = from.now;
    await expect(to.engine().plan(offer, undefined)).rejects.toThrow("no longer lets");
    expect((await from.engine().state()).offers).toEqual([]);
});

test("a copy goes on after its offer ran out, and stops when the offer is ended", async () => {
    const [from, to] = [await sandbox("source"), await sandbox("target")];
    await filed(from.workspace, { "things/a/x": "1", "things/b/x": "1" });
    const plan = await planFrom(to, from);
    let holding: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
        holding = resolve;
    });
    from.relay = async (path, response) => {
        if (path.endsWith("/bytes")) {
            await held;
        }
        return response;
    };
    const { id } = await to.engine().start({ token: plan.token, items: ["files:a"], credentials: false }, undefined);
    from.now = () => Date.now() + OFFER_MS + 1000;
    to.now = from.now;
    expect((await from.engine().state()).offers).toMatchObject([{ to: { name: "target" }, copying: true }]);
    holding?.();
    expect((await jobWhen(to, id, ended)).items.map(({ phase }) => phase)).toEqual(["done"]);

    from.now = Date.now;
    to.now = Date.now;
    const again = await planFrom(to, from);
    from.relay = async (path, response) => {
        if (path.endsWith("/ask")) {
            const [offer] = (await from.engine().state()).offers ?? [];
            if (offer?.copying === true) {
                await from.engine().revoke(offer.id);
            }
        }
        return response;
    };
    const stopped = await to
        .engine()
        .start({ token: again.token, items: ["files:b"], credentials: false }, undefined)
        .then(async (job) => jobWhen(to, job.id, ended));
    expect(stopped.items).toMatchObject([{ phase: "failed", error: expect.stringContaining("no longer lets") }]);
});

test("what a relay changes or cuts is never put in place", async () => {
    const [from, to] = [await sandbox("source"), await sandbox("target")];
    await filed(from.workspace, { "things/a/x": "the only right content" });
    const mangled = (change: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>) => async (path: string, response: Response) =>
        path.endsWith("/bytes") ? new Response(change(new Uint8Array(await response.arrayBuffer())), { headers: response.headers }) : response;
    from.relay = mangled((bytes) => bytes.map((byte, at) => (at === 60 ? byte ^ 1 : byte)));
    const plan = await planFrom(to, from);
    const { id } = await to.engine().start({ token: plan.token, items: ["files:a"], credentials: false }, undefined);
    const failed = await jobWhen(to, id, ended);
    expect(failed.items).toMatchObject([{ phase: "failed", error: "What arrived is not what the other sandbox sent." }]);
    // Cut a few times, then left alone: a cut answer is asked for again until it comes whole.
    let cuts = 0;
    from.relay = async (path, response) => {
        cuts += path.endsWith("/bytes") ? 1 : 0;
        return cuts < 4 ? await mangled((bytes) => bytes.subarray(0, 50))(path, response) : response;
    };
    await to.engine().retry(id);
    expect((await jobWhen(to, id, ended)).items).toMatchObject([{ phase: "done" }]);
    expect(cuts).toBe(4);
});

test("an organisation's sandbox goes outside it only by the press of its admins", async () => {
    const [from, to] = [await sandbox("source"), await sandbox("target")];
    from.policy = { orgId: "o1", orgName: "Acme", version: 1, sections: { secrets: "hidden" }, admins: ["admin@acme.test"] } as OrgPolicy;
    const request = await to.engine().request();
    await expect(from.engine().offer(request, false, "maintainer@acme.test")).rejects.toThrow("Only its admins");
    expect(await from.engine().offer(request, true, "Admin@acme.test")).toHaveProperty("offer");
    to.policy = { orgId: "o1", orgName: "Acme", version: 1, sections: {} } as OrgPolicy;
    const inside = await to.engine().request();
    expect(await from.engine().offer(inside, false, "maintainer@acme.test")).toHaveProperty("offer");
    await expect(from.engine().offer(inside, true, "maintainer@acme.test")).rejects.toThrow("keeps the secrets");
});
