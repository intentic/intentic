import { installBrowser } from "../browser-testing.js";
import { kitStorage } from "./kit.js";

// Which entries a kit keeps is its own (memory.test.ts in @intentic/ext-chatgpt).
test("each sandbox's value is kept apart under the kit's key, and a stored value that does not read is none", async () => {
    installBrowser();
    const chats = kitStorage("session", "test-chats");
    await chrome.storage.session.set({ "kit:test-chats": "an earlier build's" });
    expect(await chats.read("https://sandbox-1.example.dev")).toBeUndefined();

    await chats.write("https://sandbox-1.example.dev", [{ chat: "a", tabId: 1 }]);
    await chats.write("https://sandbox-2.example.dev/", [{ chat: "b", tabId: 2 }]);
    expect(await chats.read("https://sandbox-1.example.dev")).toEqual([{ chat: "a", tabId: 1 }]);
    expect(await chats.read("https://sandbox-2.example.dev")).toEqual([{ chat: "b", tabId: 2 }]);
});
