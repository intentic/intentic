import { noteOwnLink, notConnected } from "./own-link.js";

afterEach(() => noteOwnLink(true));

test("a computer is blamed only while this sandbox's own link is up", () => {
    const usual = "the device is asleep";
    expect(notConnected("omen", usual)).toBe('"omen" is not connected right now: the device is asleep');
    noteOwnLink(false, Date.parse("2026-12-28T10:27:33Z"));
    // netd repeats itself while it redials: the first drop is the one that counts.
    noteOwnLink(false, Date.parse("2026-12-28T10:29:00Z"));
    const said = notConnected("omen", usual);
    expect(said).toStartWith('"omen" is not connected right now: this sandbox\'s own connection to the internet dropped at 10:27:33 UTC');
    expect(said).not.toContain(usual);
    noteOwnLink(true);
    expect(notConnected("omen", usual)).toContain(usual);
});
