import { IN_MEMORY } from "@intentic/base/sqlite";
import { foldName } from "./name-search.js";
import { openWaStore } from "./store.js";
import { MESSAGES_PER_CHAT, type StoredMessage } from "./store-messages.js";

/* WhatsApp tells a linked device who the owner's contacts are once, by phone JID and by @lid in no fixed order, and a
 * person may write from either address. The store keeps one person per human, and names them the way the owner does. */

// JIDs built from their digits, so each reads as the number it is.
const phone = (digits: string): string => `${digits}@s.whatsapp.net`;
const lid = (digits: string): string => `${digits}@lid`;
const group = (id: string): string => `${id}@g.us`;

const VICHETA = { phone: phone("85512345678"), lid: lid("987654321") };
const VICHEA = { phone: phone("85599999999"), lid: lid("111222333") };

const message = (over: Partial<StoredMessage> & { id: string }): StoredMessage => ({
    chat: VICHETA.lid,
    fromMe: false,
    author: VICHETA.lid,
    text: `text of ${over.id}`,
    ts: 1_755_102_000,
    ...over,
});

test("a person known by phone in the address book and by @lid in a chat is one directory entry, addressed through that chat", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: VICHETA.phone, lid: VICHETA.lid, name: "Vicheta Samnang" }]);
    store.upsertContacts([{ id: VICHETA.lid, notify: "Vee" }]);
    store.upsertChats([{ id: VICHETA.lid, name: null, lastAt: 1_755_000_000 }]);
    expect(store.directory()).toEqual([
        { jid: VICHETA.lid, kind: "dm", phone: VICHETA.phone, lid: VICHETA.lid, name: "Vicheta Samnang", notify: "Vee", lastAt: 1_755_000_000 },
    ]);
});

test("a contact given by @lid lands on the person whose phone the map already knows, and one given with both teaches the map", () => {
    const store = openWaStore(IN_MEMORY);
    store.mapLid(VICHETA.lid, VICHETA.phone);
    store.upsertContacts([
        { id: VICHETA.phone, name: "Vicheta Samnang" },
        { id: VICHETA.lid, notify: "Vee", verifiedName: "Vicheta Trading", username: "vee" },
        { id: `111222333:4@lid`, phoneNumber: `85599999999:4@s.whatsapp.net`, name: "Vichea Sok" },
    ]);
    expect(store.contactCount()).toBe(2);
    expect(store.lidForPhone(VICHEA.phone)).toBe(VICHEA.lid);
    expect(store.directory()).toEqual([
        { jid: VICHETA.lid, kind: "dm", phone: VICHETA.phone, lid: VICHETA.lid, name: "Vicheta Samnang", notify: "Vee", verified: "Vicheta Trading", username: "vee" },
        { jid: VICHEA.lid, kind: "dm", phone: VICHEA.phone, lid: VICHEA.lid, name: "Vichea Sok" },
    ]);
});

test("a contact known only by @lid is one person there, and becomes one with their phone once the map pairs them, the phone's own name winning", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: VICHETA.lid, name: "Vee from the gym", notify: "Vee" }]);
    expect(store.directory()).toEqual([{ jid: VICHETA.lid, kind: "dm", lid: VICHETA.lid, name: "Vee from the gym", notify: "Vee" }]);
    store.upsertContacts([{ id: VICHETA.phone, name: "Vicheta Samnang" }]);
    expect(store.directory().map(({ jid, name }) => [jid, name])).toEqual([
        [VICHETA.lid, "Vee from the gym"],
        [VICHETA.phone, "Vicheta Samnang"],
    ]);
    store.mapLid(VICHETA.lid, VICHETA.phone);
    // Both rows are kept; the first one stored answers where both say a name.
    expect(store.directory()).toEqual([{ jid: VICHETA.lid, kind: "dm", phone: VICHETA.phone, lid: VICHETA.lid, name: "Vee from the gym", notify: "Vee" }]);
});

test("the directory lists groups first, then people by contact and by chat, each active when their latest chat was", () => {
    const store = openWaStore(IN_MEMORY);
    const stranger = phone("85577777777");
    store.mapLid(VICHETA.lid, VICHETA.phone);
    store.upsertContacts([
        { id: VICHETA.phone, name: "Vicheta Samnang" },
        { id: VICHEA.phone, name: "Vichea Sok" },
    ]);
    store.upsertChats([
        { id: stranger, name: "Dara", lastAt: 300 },
        { id: VICHETA.phone, name: "Vicheta (old)", lastAt: 900 },
        { id: VICHETA.lid, name: "Vicheta (new)", lastAt: 500 },
        { id: group("120363000000000001"), name: "Family", lastAt: 700 },
        { id: group("120363000000000002"), name: " ", lastAt: 0 },
        { id: VICHEA.phone },
    ]);
    expect(store.directory()).toEqual([
        { jid: group("120363000000000001"), kind: "group", chatName: "Family", lastAt: 700 },
        { jid: group("120363000000000002"), kind: "group" },
        // Two chats, one person: written to through the @lid one, last active in the other.
        { jid: VICHETA.lid, kind: "dm", phone: VICHETA.phone, lid: VICHETA.lid, name: "Vicheta Samnang", chatName: "Vicheta (old)", lastAt: 900 },
        { jid: VICHEA.phone, kind: "dm", phone: VICHEA.phone, name: "Vichea Sok" },
        { jid: stranger, kind: "dm", phone: stranger, chatName: "Dara", lastAt: 300 },
    ]);
});

test("a contact or chat under an address that is neither a phone nor a @lid is kept and not listed, unless it names the person's own", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([
        { id: "1234@hosted", name: "Nobody to write to" },
        { id: "5678@hosted", lid: VICHEA.lid, name: "Vichea Sok" },
        { id: "status@broadcast", name: "Status" },
    ]);
    store.upsertChats([{ id: "13135550002@bot", name: "Meta AI" }]);
    expect(store.contactCount()).toBe(2);
    expect(store.directory()).toEqual([{ jid: VICHEA.lid, kind: "dm", lid: VICHEA.lid, name: "Vichea Sok" }]);
});

test("a person is named by the owner, then the chat, then themselves, then their business, from either address", () => {
    const store = openWaStore(IN_MEMORY);
    store.mapLid(VICHETA.lid, VICHETA.phone);
    const names = (): (string | undefined)[] => [store.nameOf(VICHETA.phone), store.nameOf(VICHETA.lid)];
    expect(names()).toEqual([undefined, undefined]);
    store.upsertContacts([{ id: VICHETA.phone, verifiedName: "Vicheta Trading" }]);
    expect(names()).toEqual(["Vicheta Trading", "Vicheta Trading"]);
    store.upsertContacts([{ id: VICHETA.phone, notify: "Vee" }]);
    expect(names()).toEqual(["Vee", "Vee"]);
    // A chat's title answers for the address the chat is under.
    store.upsertChats([{ id: VICHETA.lid, name: "Vicheta S." }]);
    expect(names()).toEqual(["Vee", "Vicheta S."]);
    store.upsertContacts([{ id: VICHETA.phone, name: "Vicheta Samnang" }]);
    expect(names()).toEqual(["Vicheta Samnang", "Vicheta Samnang"]);
    expect(store.nameOf(group("120363000000000009"))).toBeUndefined();
});

test("an empty or missing name from a later event never erases one already known", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: VICHETA.phone, name: "Vicheta Samnang", notify: "Vee" }]);
    store.upsertContacts([{ id: VICHETA.phone, name: "", notify: null }]);
    expect(store.nameOf(VICHETA.phone)).toBe("Vicheta Samnang");
    expect(store.search("vee")[0]).toMatchObject({ name: "Vicheta Samnang", notify: "Vee" });
});

test("a name resolves when it is exact or a unique word prefix, and lists the candidates when it is not", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([
        { id: VICHETA.phone, lid: VICHETA.lid, name: "Vicheta Samnang" },
        { id: VICHEA.phone, lid: VICHEA.lid, name: "Vichea Sok" },
    ]);
    expect(store.resolve("vicheta samnang")).toMatchObject({ kind: "found", entry: { jid: VICHETA.lid, name: "Vicheta Samnang" } });
    expect(store.resolve("Samnang")).toMatchObject({ kind: "found", entry: { jid: VICHETA.lid } });
    // Both start with "vich": the store will not guess between two people.
    const both = store.resolve("Vich");
    expect(both.kind).toBe("ambiguous");
    expect(both.kind === "ambiguous" ? both.candidates.map((entry) => entry.name).toSorted() : []).toEqual(["Vichea Sok", "Vicheta Samnang"]);
    expect(store.resolve("Dara")).toEqual({ kind: "none" });
});

test("a loose substring hit resolves only when nothing else matches at all", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: VICHETA.phone, name: "Vicheta Samnang" }]);
    expect(store.resolve("chet")).toMatchObject({ kind: "found", entry: { name: "Vicheta Samnang" } });
    store.upsertContacts([{ id: VICHEA.phone, name: "Chetra Kim" }]);
    // "Chetra" is a word-prefix match and outranks the substring inside "Vicheta".
    expect(store.resolve("chet")).toMatchObject({ kind: "found", entry: { name: "Chetra Kim" } });
});

test("names match without case or Latin accents, and scripts with their own marks match themselves", () => {
    expect(foldName("  José   ÁLVAREZ ")).toBe("jose alvarez");
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([
        { id: VICHETA.phone, name: "José Álvarez" },
        { id: VICHEA.phone, name: "វិចិត្រា" },
    ]);
    expect(store.resolve("jose")).toMatchObject({ kind: "found", entry: { name: "José Álvarez" } });
    expect(store.resolve("វិចិត្រា")).toMatchObject({ kind: "found", entry: { name: "វិចិត្រា" } });
});

test("a number finds the person it belongs to", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: VICHETA.phone, name: "Vicheta Samnang" }]);
    expect(store.search("+855 1234")).toMatchObject([{ name: "Vicheta Samnang" }]);
});

test("a group listed as a history-sync contact becomes a chat named by its subject, searchable like a person", () => {
    const store = openWaStore(IN_MEMORY);
    store.upsertContacts([{ id: group("120363000000000001"), name: "Family" }]);
    expect(store.contactCount()).toBe(0);
    expect(store.resolve("family")).toMatchObject({ kind: "found", entry: { jid: group("120363000000000001"), kind: "group", chatName: "Family" } });
    expect(store.nameOf(group("120363000000000001"))).toBe("Family");
    // One with no subject goes by what the group calls itself.
    store.upsertContacts([{ id: group("120363000000000002"), notify: "Neighbours" }]);
    expect(store.nameOf(group("120363000000000002"))).toBe("Neighbours");
});

test("a phone number is sent through the chat WhatsApp keeps for that person, else their @lid, else the number", () => {
    const store = openWaStore(IN_MEMORY);
    expect(store.chatForPhone(VICHETA.phone)).toBe(VICHETA.phone);
    expect(store.chatForPhone(VICHETA.phone, VICHETA.lid)).toBe(VICHETA.lid);
    // An existing chat under the phone JID wins over a @lid nobody has a chat under.
    store.upsertChats([{ id: VICHETA.phone }]);
    expect(store.chatForPhone(VICHETA.phone, VICHETA.lid)).toBe(VICHETA.phone);
    store.mapLid(VICHETA.lid, VICHETA.phone);
    store.upsertChats([{ id: VICHETA.lid }]);
    expect(store.chatForPhone(VICHETA.phone)).toBe(VICHETA.lid);
});

test("the LID map ignores pairs that are not one @lid and one phone JID, and strips device suffixes", () => {
    const store = openWaStore(IN_MEMORY);
    store.mapLid(VICHETA.phone, VICHETA.lid);
    expect(store.phoneForLid(VICHETA.lid)).toBeUndefined();
    store.mapLid(`987654321:3@lid`, `85512345678:3@s.whatsapp.net`);
    expect(store.phoneForLid(VICHETA.lid)).toBe(VICHETA.phone);
    expect(store.lidForPhone(VICHETA.phone)).toBe(VICHETA.lid);
});

test("a chat's log keeps the first copy of a message, reads back oldest first, and drops its oldest past the cap", () => {
    const store = openWaStore(IN_MEMORY);
    store.addMessages([message({ id: "A", ts: 100 }), message({ id: "B", ts: 200 })]);
    // The same message replayed by a later history sync changes nothing.
    store.addMessages([message({ id: "A", ts: 100, text: "replayed" })]);
    expect(store.recent(VICHETA.lid, 10).map((row) => [row.id, row.text])).toEqual([
        ["A", "text of A"],
        ["B", "text of B"],
    ]);
    expect(store.recent(VICHETA.lid, 10, 200).map((row) => row.id)).toEqual(["A"]);
    expect(store.oldest(VICHETA.lid)?.id).toBe("A");

    store.addMessages(Array.from({ length: MESSAGES_PER_CHAT }, (_unused, index) => message({ id: `N${index}`, ts: 1_000 + index })));
    expect(store.countIn(VICHETA.lid)).toBe(MESSAGES_PER_CHAT);
    expect(store.message("A")).toBeUndefined();
    expect(store.oldest(VICHETA.lid)?.id).toBe("N0");
});

test("an edit rewrites a stored message's text, and a delete keeps the line but drops its words and its raw form", () => {
    const store = openWaStore(IN_MEMORY);
    store.addMessages([message({ id: "A", raw: "{}" }), message({ id: "B", raw: "{}" })]);
    store.editMessage(VICHETA.lid, "A", "fixed [edited]");
    store.deleteMessage(VICHETA.lid, "B");
    expect(store.message("A", VICHETA.lid)).toMatchObject({ text: "fixed [edited]", raw: "{}" });
    expect(store.message("B", VICHETA.lid)).toEqual({ chat: VICHETA.lid, id: "B", fromMe: false, author: VICHETA.lid, text: "[deleted]", ts: 1_755_102_000 });
});

test("status updates, broadcast lists and channels are not chats", () => {
    const store = openWaStore(IN_MEMORY);
    store.addMessages([message({ id: "S", chat: "status@broadcast" }), message({ id: "N", chat: "120363@newsletter" })]);
    store.upsertChats([{ id: "1234@broadcast" }]);
    expect(store.directory()).toEqual([]);
    expect(store.message("S")).toBeUndefined();
});

test("meta values survive alongside the data, and closing twice is harmless", () => {
    const store = openWaStore(IN_MEMORY);
    expect(store.meta("contacts_synced_at")).toBeUndefined();
    store.setMeta("contacts_synced_at", "1");
    store.setMeta("contacts_synced_at", "2");
    expect(store.meta("contacts_synced_at")).toBe("2");
    store.close();
    store.close();
});
