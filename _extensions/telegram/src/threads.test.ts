import type { TelegramMessage } from "./client.js";
import { routeOf, type StoredThreads, type TelegramRoute, THREAD_MEMORY_MAX, threadMemory } from "./threads.js";

// Where a Telegram message's conversation lives: a private chat, or a request's reply chain in a group.

const ours = { usernames: new Set(["acme_bot"]), selfIds: new Set([777]) };
const group = { id: -100123, type: "supergroup", title: "eng" };

const message = (over: Partial<TelegramMessage> = {}): TelegramMessage => ({ message_id: 11, chat: group, date: 0, from: { id: 42 }, text: "hi", ...over });

test.each<[string, Partial<TelegramMessage>, TelegramRoute]>([
    ["a private chat is one conversation, always addressed", { chat: { id: 42, type: "private" } }, { addressed: true }],
    ["a plain message in a group is not for us, and belongs to no thread", {}, { addressed: false, anchor: 11 }],
    ["a mention, in any case, roots a chain at itself", { text: "hey @ACME_bot look" }, { addressed: true, thread: "11", anchor: 11 }],
    ["a command naming the bot does too, inside its forum topic", { text: "/status@acme_bot", message_thread_id: 5, is_topic_message: true }, { addressed: true, thread: "5/11", anchor: 11, topic: 5 }],
    ["a reply to somebody else is not for us", { reply_to_message: message({ message_id: 9 }) }, { addressed: false, anchor: 11 }],
])("%s", (_, over, route) => {
    expect(routeOf(message(over), ours, threadMemory())).toEqual(route);
});

test("a reply into a remembered chain joins it without a mention; one to a forgotten post of ours roots there", () => {
    const memory = threadMemory();
    memory.remember(String(group.id), 30, "20");
    const reply = (to: Partial<TelegramMessage>) => message({ message_id: 31, reply_to_message: message({ message_id: 30, ...to }) });
    expect(routeOf(reply({}), ours, memory)).toMatchObject({ addressed: true, thread: "20" });
    const forgotten = message({ message_id: 41, reply_to_message: message({ message_id: 40, from: { id: 777, is_bot: true } }) });
    expect(routeOf(forgotten, ours, memory)).toMatchObject({ addressed: true, thread: "40" });
});

test("the memory keeps the most recent messages, and what was stored before the process started", async () => {
    let stored: StoredThreads = { "-1:1": "1" };
    const document = {
        read: async () => stored,
        update: async (change: (current: StoredThreads) => StoredThreads) => {
            stored = change(stored);
            return stored;
        },
    };
    const memory = threadMemory(document);
    memory.remember("-1", 2, "1");
    await Promise.resolve();
    await Promise.resolve();
    expect(memory.threadOf("-1", 1)).toBe("1");
    expect(memory.threadOf("-1", 2)).toBe("1");
    const bounded = threadMemory();
    for (let id = 0; id <= THREAD_MEMORY_MAX; id += 1) {
        bounded.remember("-1", id, "x");
    }
    expect(bounded.threadOf("-1", 0)).toBeUndefined();
    expect(bounded.threadOf("-1", THREAD_MEMORY_MAX)).toBe("x");
});
