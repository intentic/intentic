import { acceptLanguage } from "./fingerprint.js";

// Playwright's own Accept-Language uses `locale` alone, one tag against a multi-tag navigator.languages; spelled out
// from that same list here. A single language goes bare: real browsers write no ";q=1.0".
test.each([
    [["en-GB", "en-US", "en"], "en-GB,en-US;q=0.9,en;q=0.8"],
    [["en-US"], "en-US"],
])("a device's languages %j are asked for as %s", (languages, header) => {
    expect(acceptLanguage(languages)).toBe(header);
});
