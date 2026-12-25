// Keeps other sites' cookies out of every page but those of the sites in `given.json`, and says when it has
// (../third_party.rs). It runs each time it is loaded; what it sets, the engine keeps.
const settle = async () => {
    const { sites, word } = await (await fetch(chrome.runtime.getURL("given.json"))).json();
    await chrome.privacy.websites.thirdPartyCookiesAllowed.set({ value: false });
    const { cookies } = chrome.contentSettings;
    await cookies.clear({});
    for (const site of sites) {
        for (const secondaryPattern of [`*://${site}/*`, `*://*.${site}/*`]) {
            try {
                await cookies.set({ primaryPattern: "<all_urls>", secondaryPattern, setting: "allow" });
            } catch {
                // A number for a name has no names under it, which the engine will not be told of.
            }
        }
    }
    await chrome.cookies.set({ url: "https://intentic.invalid/", name: "told", value: word, secure: true });
};

settle();
