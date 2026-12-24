import { type CardConfig, type Connection, accountsFrom, connectionOf, credentialOf, retargetAs, selectAccount } from "./accounts.js";

// The daemon writes these; the shape of the fixture IS the contract with cli-env.ts (envSuffix + one var per
// manifest env key), so it is spelled out rather than built by a helper that could drift from it.
const shellEnv = (suffix: string, overrides: Record<string, string> = {}): Record<string, string> => ({
    [`GOOGLE_MODE_${suffix}`]: "user",
    [`GOOGLE_EMAIL_${suffix}`]: "ana@example.com",
    [`GOOGLE_ACCESS_${suffix}`]: "write",
    ...overrides,
});

const card = (overrides: CardConfig = {}): Connection =>
    connectionOf("google", { mode: "user", email: "ana@example.com", access: "write", clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token", ...overrides });

const SERVICE_KEY = JSON.stringify({
    client_email: "bot@proj.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
});

describe("accountsFrom", () => {
    it("finds one account per GOOGLE_MODE_* and names it after the suffix", () => {
        const found = accountsFrom({ ...shellEnv("GOOGLE"), ...shellEnv("WORK_GMAIL", { GOOGLE_EMAIL_WORK_GMAIL: "ana@work.com" }) });
        expect(found).toEqual([
            { name: "google", email: "ana@example.com", access: "write", mode: "user" },
            { name: "work_gmail", email: "ana@work.com", access: "write", mode: "user" },
        ]);
    });

    it("ignores everything in the environment that is not a Google card", () => {
        expect(accountsFrom({ PATH: "/usr/bin", GITHUB_TOKEN_GITHUB: "x" })).toEqual([]);
    });
});

describe("connectionOf", () => {
    it("reads the credential a card with its own client carries", () => {
        expect(card().credential).toEqual({ mode: "user", clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token" });
        expect(card().problem).toBeUndefined();
    });

    it("parses a company card's service account key and defaults its token endpoint", () => {
        expect(connectionOf("co", { mode: "domain", email: "ana@company.com", serviceAccountKey: SERVICE_KEY }).credential).toMatchObject({
            mode: "domain",
            clientEmail: "bot@proj.iam.gserviceaccount.com",
            tokenUri: "https://oauth2.googleapis.com/token",
        });
    });

    // A card the owner half-filled must be VISIBLE with its reason, not absent: "no Google account is
    // connected" is the wrong sentence to show someone looking straight at their card.
    it("keeps a half-filled card and says what is missing", () => {
        const half = card({ refreshToken: "" });
        expect(half.credential).toBeUndefined();
        expect(half.problem).toContain("refresh token");
        expect(() => credentialOf(half)).toThrow(/refresh token/);
    });

    // A Connect Google card holds no client of its own: its token is refreshed on the platform's client, through the
    // daemon, which finds the card by its id.
    it("reads a card with no client of its own as a platform sign-in, and an unsigned one as not signed in", () => {
        expect(connectionOf("work", { mode: "user", email: "me@x.com", refreshToken: "rt" }).credential).toEqual({ mode: "platform", cardId: "work", refreshToken: "rt" });
        const unsigned = connectionOf("work", { mode: "user", email: "me@x.com" });
        expect(unsigned.credential).toBeUndefined();
        expect(unsigned.problem).toMatch(/Connect Google/);
    });

    it("calls a service account key that is not JSON what it is", () => {
        expect(connectionOf("co", { mode: "domain", email: "a@b.com", serviceAccountKey: "not json" }).problem).toMatch(/not valid JSON/);
    });

    it("treats anything but an explicit read as read & write", () => {
        expect(card({ access: "read" }).access).toBe("read");
        expect(card({ access: "" }).access).toBe("write");
    });
});

describe("selectAccount", () => {
    const [one] = accountsFrom(shellEnv("GOOGLE"));
    const both = accountsFrom({ ...shellEnv("GOOGLE"), ...shellEnv("WORK_GMAIL", { GOOGLE_EMAIL_WORK_GMAIL: "ana@work.com" }) });

    it("takes the only account when there is one", () => {
        expect(selectAccount([one!], undefined).name).toBe("google");
    });

    it("says how to add one when there are none", () => {
        expect(() => selectAccount([], undefined)).toThrow(/No Google account is connected/);
    });

    /* The case this function exists for. Picking the first would send mail from whichever card sorted first. */
    it("refuses to guess between several, and lists them", () => {
        expect(() => selectAccount(both, undefined)).toThrow(/pass --account.*google.*work_gmail/s);
    });

    it("selects by name, by the name Google-cased, and by email", () => {
        expect(selectAccount(both, "work_gmail").name).toBe("work_gmail");
        expect(selectAccount(both, "work-gmail").name).toBe("work_gmail");
        expect(selectAccount(both, "ana@work.com").name).toBe("work_gmail");
    });

    it("names what IS connected when the wanted one is not", () => {
        expect(() => selectAccount(both, "personal")).toThrow(/No connected Google account called "personal"/);
    });
});

describe("retargetAs", () => {
    const personal = card();
    const company = connectionOf("co", { mode: "domain", email: "ana@company.com", serviceAccountKey: SERVICE_KEY });

    it("acts as another address only on a company connection", () => {
        expect(retargetAs(company, "bo@example.com").email).toBe("bo@example.com");
        expect(() => retargetAs(personal, "bo@example.com")).toThrow(/only works on a company/);
    });

    // `gw drive get <id> --as md` was refused on a personal grant, and on a company one imroleted a user called "md".
    it("leaves a value that is no address to the command that reads it", () => {
        expect(retargetAs(personal, "md")).toBe(personal);
        expect(retargetAs(company, "pdf")).toBe(company);
    });
});
