import type { JsonFile } from "../../../store/json-file.js";
import { createCredentialModels, type KnownLists, meteredModels, REFUSED_FOR_MS, type RefusedModels, retiredIn, UNREAD_RETRY_MS } from "../translator-models.js";

// What each credential's plan includes, kept between reads of the account rows: read once, handed out as held, re-read
// in the background once old, and at once when the translator turned a request away from it.

const MINUTE = 60_000;

// Lets a read started in the background land.
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const reader = (lists: ReadonlyMap<string, readonly string[] | Error>) => {
    const asked: string[] = [];
    const read = async (name: string): Promise<readonly string[]> => {
        asked.push(name);
        const list = lists.get(name);
        if (list instanceof Error) {
            throw list;
        }
        return list ?? [];
    };
    return { asked, read };
};

test("a credential's list is its bare model ids, read once and then handed out as held", async () => {
    const { asked, read } = reader(new Map([["free", ["gpt-6-luna", "ic-0123456789/gpt-6-luna", "gpt-6.1-terra", "ic-0123456789/gpt-6.1-terra"]]]));
    const models = createCredentialModels({ read, now: () => 0 });

    expect(await models.of(["free"])).toEqual(new Map([["free", ["gpt-6-luna", "gpt-6.1-terra"]]]));
    expect(await models.of(["free"])).toEqual(new Map([["free", ["gpt-6-luna", "gpt-6.1-terra"]]]));
    expect(asked).toEqual(["free"]);
});

test("a list that cannot be read, or reads empty, is no list", async () => {
    const { read } = reader(new Map<string, readonly string[] | Error>([["broken", new Error("translator down")], ["empty", []]]));
    const models = createCredentialModels({ read, now: () => 0 });

    expect(await models.of(["broken", "empty"])).toEqual(new Map());
});

test("an old list is still handed out while the next is read, and the next read replaces it", async () => {
    let clock = 0;
    const lists = new Map<string, readonly string[]>([["team", ["gpt-6.2-sol"]]]);
    const { asked, read } = reader(lists);
    const models = createCredentialModels({ read, now: () => clock });
    await models.of(["team"]);

    lists.set("team", ["gpt-6.2-sol", "gpt-6.2-astra"]);
    clock = 11 * MINUTE;
    expect(await models.of(["team"])).toEqual(new Map([["team", ["gpt-6.2-sol"]]]));
    await settled();
    expect(await models.of(["team"])).toEqual(new Map([["team", ["gpt-6.2-sol", "gpt-6.2-astra"]]]));
    expect(asked).toEqual(["team", "team"]);
});

// The translator restarts under the daemon (a version swap, a crash the supervisor answers), and a list read while it is
// down reads as nothing. Taken for the credential's list, it dropped every plan's limits for the next ten minutes: a
// Free sign-in read as running Sol again, and every Sol request was placed on it first to be turned away.
test("a re-read that fails keeps the list already held, and the next read tries again", async () => {
    let clock = 0;
    const lists = new Map<string, readonly string[] | Error>([["free", ["gpt-6-luna"]]]);
    const { asked, read } = reader(lists);
    const models = createCredentialModels({ read, now: () => clock });
    await models.of(["free"]);

    lists.set("free", new Error("translator restarting"));
    models.recheck("free");
    await settled();
    expect(await models.of(["free"])).toEqual(new Map([["free", ["gpt-6-luna"]]]));

    lists.set("free", ["gpt-6-luna", "gpt-6.2-sol"]);
    clock = 11 * MINUTE;
    await models.of(["free"]);
    await settled();
    expect(await models.of(["free"])).toEqual(new Map([["free", ["gpt-6-luna", "gpt-6.2-sol"]]]));
    expect(asked).toEqual(["free", "free", "free"]);
});

// 2026-12-20: the host woke with the Team sign-in spent, the translator not yet answering, and every list read in the boot's
// first second held as "no list" for ten minutes. A Free sign-in then read as having room for GPT-6.3-Astra.
test("a credential whose list could not be read is asked again within seconds, not ten minutes on", async () => {
    let clock = 0;
    const lists = new Map<string, readonly string[] | Error>([["team", new Error("translator starting")]]);
    const { asked, read } = reader(lists);
    const models = createCredentialModels({ read, now: () => clock });
    expect(await models.of(["team"])).toEqual(new Map());

    lists.set("team", ["gpt-6.3-astra", "gpt-6-luna"]);
    clock = UNREAD_RETRY_MS - 1;
    expect(await models.of(["team"])).toEqual(new Map());
    clock = UNREAD_RETRY_MS;
    expect(await models.of(["team"])).toEqual(new Map([["team", ["gpt-6.3-astra", "gpt-6-luna"]]]));
    expect(asked).toEqual(["team", "team"]);
});

// A store of the last lists held in memory, written whole on each update as the file is.
const listsStore = (initial: KnownLists = {}) => {
    let value = initial;
    let writes = 0;
    const store: JsonFile<KnownLists> = {
        read: async () => value,
        state: async () => ({ value, unreadable: false }),
        update: async (change) => {
            const next = change(value);
            if (next !== value) {
                writes += 1;
            }
            value = next;
            return value;
        },
    };
    return { store, written: () => value, writes: () => writes };
};

test("a boot hands out the lists the translator last gave while it cannot answer, and its first answer replaces them", async () => {
    const lists = new Map<string, readonly string[] | Error>([
        ["team", new Error("translator starting")],
        ["free", new Error("translator starting")],
    ]);
    const { read } = reader(lists);
    const { store, written } = listsStore({ team: ["gpt-6.3-astra", "gpt-6-luna"], free: ["gpt-6-luna"] });
    const models = createCredentialModels({ read, lists: store, now: () => 0 });

    expect(await models.of(["team", "free"])).toEqual(
        new Map([
            ["team", ["gpt-6.3-astra", "gpt-6-luna"]],
            ["free", ["gpt-6-luna"]],
        ]),
    );
    await settled();
    expect(await models.of(["team"])).toEqual(new Map([["team", ["gpt-6.3-astra", "gpt-6-luna"]]]));

    lists.set("team", ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"]);
    models.recheck("team");
    await settled();
    expect(await models.of(["team"])).toEqual(new Map([["team", ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"]]]));
    expect(written()).toEqual({ team: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"], free: ["gpt-6-luna"] });
});

test("each list read is kept on disk, and a read that changes nothing writes nothing", async () => {
    let clock = 0;
    const { read } = reader(new Map([["team", ["gpt-6.3-astra"]]]));
    const { store, written, writes } = listsStore();
    const models = createCredentialModels({ read, lists: store, now: () => clock });

    await models.of(["team"]);
    expect(written()).toEqual({ team: ["gpt-6.3-astra"] });
    clock = 11 * MINUTE;
    await models.of(["team"]);
    await settled();
    expect(writes()).toBe(1);
});

test("a recheck reads the credential again at once", async () => {
    const lists = new Map<string, readonly string[]>([["free", ["gpt-6-luna"]]]);
    const { asked, read } = reader(lists);
    const models = createCredentialModels({ read, now: () => 0 });
    await models.of(["free"]);

    lists.set("free", ["gpt-6-luna", "gpt-6.2-sol"]);
    models.recheck("free");
    await settled();
    expect(await models.of(["free"])).toEqual(new Map([["free", ["gpt-6-luna", "gpt-6.2-sol"]]]));
    expect(asked).toEqual(["free", "free"]);
});

// A store held in memory, written whole on each update as the file is.
const memoryStore = (initial: RefusedModels = {}) => {
    let value = initial;
    const store: JsonFile<RefusedModels> = {
        read: async () => value,
        state: async () => ({ value, unreadable: false }),
        update: async (change) => {
            value = change(value);
            return value;
        },
    };
    return { store, written: () => value };
};

// 2026-11-20: the translator listed GPT-6.1-Terra and GPT-6 Chat Thinking for both ChatGPT Free sign-ins, which ChatGPT
// refused on every request.
const FREE = ["gpt-6-chat-thinking", "gpt-6-luna", "gpt-6.1-terra", "gpt-5.6-terra"];

test("a model the provider refused on a credential leaves that credential's list, and only that one's", async () => {
    const { read } = reader(new Map([["free", FREE], ["team", ["gpt-6.2-sol", ...FREE]]]));
    const { store, written } = memoryStore();
    const models = createCredentialModels({ read, store, now: () => 1_000 });

    await models.refused("free", "gpt-6.1-terra");
    await models.refused("free", "gpt-6-chat-thinking");

    expect(await models.of(["free", "team"])).toEqual(
        new Map([
            ["free", ["gpt-6-luna", "gpt-5.6-terra"]],
            ["team", ["gpt-6.2-sol", ...FREE]],
        ]),
    );
    // Both refusals kept, though they were filed together.
    expect(written()).toEqual({ free: { "gpt-6.1-terra": 1_000, "gpt-6-chat-thinking": 1_000 } });
});

// 2026-12-17: a ChatGPT plan upgraded after a refusal kept the model it now included off its credential for three days.
test("a press lets every refusal go, on disk too, and has each held list read again on its next ask", async () => {
    const { asked, read } = reader(new Map([["free", FREE]]));
    let clock = 1_000;
    const { store, written } = memoryStore({ gone: { "gpt-6.2-sol": 1_000 - REFUSED_FOR_MS } });
    const models = createCredentialModels({ read, store, now: () => clock });
    await models.refused("free", "gpt-6.1-terra");
    expect((await models.of(["free"])).get("free")).not.toContain("gpt-6.1-terra");
    expect(asked).toEqual(["free"]);

    // Only the refusals that still stood are named; the one already over is let go as well.
    expect(await models.forgetRefused()).toEqual(["free:gpt-6.1-terra"]);
    expect(written()).toEqual({});
    clock += 1;
    expect((await models.of(["free"])).get("free")).toEqual(FREE);
    await settled();
    expect(asked).toEqual(["free", "free"]);
});

test("a refusal kept on disk holds across a restart, and is over once REFUSED_FOR_MS has passed", async () => {
    const { read } = reader(new Map([["free", FREE]]));
    let clock = 5_000;
    const { store } = memoryStore({ free: { "gpt-6.1-terra": 5_000 } });
    const models = createCredentialModels({ read, store, now: () => clock });

    expect((await models.of(["free"])).get("free")).toEqual(["gpt-6-chat-thinking", "gpt-6-luna", "gpt-5.6-terra"]);
    clock = 5_000 + REFUSED_FOR_MS;
    expect((await models.of(["free"])).get("free")).toEqual(FREE);
});

test("a model refused on every credential that lists it is withdrawn; one another credential still runs is not", async () => {
    const { read } = reader(new Map([["free-a", FREE], ["free-b", FREE], ["team", ["gpt-6.2-sol", ...FREE]]]));
    const models = createCredentialModels({ read, now: () => 0 });
    await models.refused("free-a", "gpt-6.1-terra");
    await models.refused("free-b", "gpt-6.1-terra");

    expect(await models.withdrawn(["free-a", "free-b"])).toEqual(["gpt-6.1-terra"]);
    expect(await models.withdrawn(["free-a", "free-b", "team"])).toEqual([]);
});

test("a store that cannot be read or written leaves the refusal held in memory", async () => {
    const { read } = reader(new Map([["free", FREE]]));
    const broken: JsonFile<RefusedModels> = {
        read: async () => { throw new Error("disk"); },
        state: async () => { throw new Error("disk"); },
        update: async () => { throw new Error("disk"); },
    };
    const models = createCredentialModels({ read, store: broken, now: () => 0 });

    await models.refused("free", "gpt-6.1-terra");
    expect((await models.of(["free"])).get("free")).not.toContain("gpt-6.1-terra");
});

test("a reading is checked against each model once, and on Google only against the ones it meters", () => {
    const google = ["gemini-helium", "ic-0123456789/gemini-helium", "claude-opus-5-5-high", "tab_flash_lite_preview", "paper-volcano-eap", "ic-0123456789/paper-volcano-eap"];
    expect(meteredModels("gemini", google)).toEqual([{ id: "gemini-helium" }, { id: "claude-opus-5-5-high" }]);
    expect(meteredModels("codex", ["gpt-6-luna", "ic-0123456789/gpt-6-luna"])).toEqual([{ id: "gpt-6-luna" }]);
});

test("a provider's retired models are the ones any of its own readings names, each once", () => {
    const reading = (retiredModels?: string[]) => ({ groups: [], measuredAt: 0, ...(retiredModels === undefined ? {} : { retiredModels }) });
    const readings = { "gemini:a.json": reading(["paper-volcano-eap"]), "gemini:b.json": reading(["paper-volcano-eap"]), "gemini:c.json": reading(), "codex:d.json": reading(["gpt-5"]) };
    expect(retiredIn(readings, "gemini:")).toEqual(["paper-volcano-eap"]);
    expect(retiredIn(readings, "grok:")).toEqual([]);
});
