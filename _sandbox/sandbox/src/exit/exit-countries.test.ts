import { countryLocale, countryName, isCountryCode, rankCountries } from "./exit-countries.js";

test("country codes render as names, case-insensitively, and never throw", () => {
    expect(countryName("DE")).toBe("Germany");
    expect(countryName("de")).toBe("Germany");
    expect(countryName("JP")).toBe("Japan");
    // ZZ is CLDR's placeholder for "Unknown Region", not a country an exit can come out of.
    expect(countryName("ZZ")).toBe("ZZ");
    expect(countryName("QQ")).toBe("QQ");
    expect(countryName("!!")).toBe("!!");
});

test("only real countries pass the code gate", () => {
    // Without this gate, ICU's own placeholders and fallback-to-input make every input look like a valid country.
    expect(isCountryCode("DE")).toBe(true);
    expect(isCountryCode("de")).toBe(true);
    expect(isCountryCode("ZZ")).toBe(false);
    expect(isCountryCode("XA")).toBe(false);
    expect(isCountryCode("QQ")).toBe(false);
    expect(isCountryCode("D")).toBe(false);
    expect(isCountryCode("DEU")).toBe(false);
});

test.each([
    ["DE", { timezone: "Europe/Berlin", locale: "de-DE", languages: ["de-DE", "de", "en"] }],
    // English-speaking countries get no duplicate "en".
    ["GB", { timezone: "Europe/London", locale: "en-GB", languages: ["en-GB", "en"] }],
    // Many zones: the populous one, not ICU's alphabetically first.
    ["US", { timezone: "America/New_York" }],
    ["BR", { timezone: "America/Sao_Paulo" }],
    ["AU", { timezone: "Australia/Sydney" }],
    ["ZZ", { timezone: "Etc/UTC" }],
])("a browser leaving through %s gets that country's clock and languages", (country, expected) => {
    expect(countryLocale(country)).toMatchObject(expected);
});

test("counted countries rank by how much is actually there", () => {
    const ranked = rankCountries(
        new Map([
            ["DE", 4],
            ["JP", 9],
            ["FR", 1],
        ]),
    );
    expect(ranked.map((point) => point.country)).toEqual(["JP", "DE", "FR"]);
    expect(ranked[0]?.countryName).toBe("Japan");
    expect(ranked[0]?.share).toBeCloseTo(9 / 14);
    // An empty pool is a legal answer (no exit pasted yet), not a divide by zero.
    expect(rankCountries(new Map())).toEqual([]);
});
