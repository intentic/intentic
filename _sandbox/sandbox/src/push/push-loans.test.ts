import { PUSH_LOAN_LIFE_MS, PUSH_LOAN_MAX, type PushLoan, PushLoansBodySchema } from "@intentic/api-contract/ingress";
import { generateVAPIDKeys } from "web-push";
import { ownersBrowsers, pushLoans } from "./push-loans.js";
import type { StoredChannel } from "./push-store.js";

const HOUR = 3_600_000;
// web-push holds an expiry against its own clock, so the tests run behind the real one by more than they move ahead.
const NOW = Date.now() - 20 * HOUR;
const OWNER = "owner@example.com";

const browser = (name: string, member?: string): StoredChannel => ({
    kind: "webpush",
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    keys: { p256dh: `p-${name}`, auth: `a-${name}` },
    ...(member === undefined ? {} : { member }),
});

const setup = (channels: StoredChannel[], answers: number[] = []) => {
    const keys = generateVAPIDKeys();
    const sent: PushLoan[][] = [];
    const state = { channels, now: NOW };
    const pass = pushLoans({
        push: { keys: async () => keys, list: async () => state.channels },
        ownerEmail: async () => OWNER,
        lend: async (loans) => {
            sent.push(loans);
            return answers.shift() ?? 200;
        },
        now: () => state.now,
    });
    return { pass, sent, state, keys };
};

describe("lending the owner's browsers", () => {
    it("lends the owner's and those that name nobody, never another member's nor a phone's", () => {
        const channels: StoredChannel[] = [browser("mine", "Owner@Example.com"), browser("theirs", "guest@example.com"), browser("unnamed"), { kind: "relay", deviceId: "d", secret: "s", relay: "https://api.example.com", platform: "ios", member: OWNER } as never];
        expect(ownersBrowsers(channels, OWNER).map((channel) => channel.endpoint.split("/").at(-1))).toEqual(["mine", "unnamed"]);
        expect(ownersBrowsers(Array.from({ length: 30 }, (_, index) => browser(`b${index}`)), OWNER)).toHaveLength(PUSH_LOAN_MAX);
    });

    it("signs each for its own push service, for less than a day, and the platform's schema takes it", async () => {
        const { pass, sent, keys } = setup([browser("mine", OWNER)]);
        await pass();
        const [loan] = PushLoansBodySchema.parse({ channels: sent[0] }).channels;
        expect(loan?.until).toBeGreaterThan(NOW + 23 * HOUR);
        expect(loan?.until).toBeLessThanOrEqual(NOW + PUSH_LOAN_LIFE_MS);
        const [, token, key] = /^vapid t=([^,]+), k=(.+)$/u.exec(loan?.authorization ?? "") ?? [];
        expect(key).toBe(keys.publicKey);
        const claims = JSON.parse(Buffer.from(token?.split(".")[1] ?? "", "base64url").toString("utf8")) as { aud: string; exp: number };
        expect(claims.aud).toBe("https://fcm.googleapis.com");
        expect(claims.exp * 1000).toBeLessThanOrEqual(NOW + PUSH_LOAN_LIFE_MS);
        expect(JSON.stringify(sent)).not.toContain(keys.privateKey);
    });

    it("goes again when the list changed or six hours are over, and takes back the last one once", async () => {
        const { pass, sent, state } = setup([browser("a", OWNER)]);
        await pass();
        await pass();
        expect(sent).toHaveLength(1);
        state.channels = [browser("a", OWNER), browser("b", OWNER)];
        await pass();
        expect(sent.at(-1)).toHaveLength(2);
        state.now += 5 * HOUR;
        await pass();
        expect(sent).toHaveLength(2);
        state.now += HOUR;
        await pass();
        expect(sent).toHaveLength(3);
        state.channels = [];
        await pass();
        state.now += 12 * HOUR;
        await pass();
        expect(sent).toHaveLength(4);
        expect(sent.at(-1)).toEqual([]);
    });

    it("asks a platform that failed again, and one without the route no more", async () => {
        const failing = setup([browser("a", OWNER)], [503, 200]);
        await failing.pass();
        await failing.pass();
        await failing.pass();
        expect(failing.sent).toHaveLength(2);
        const old = setup([browser("a", OWNER)], [404]);
        await old.pass();
        await old.pass();
        expect(old.sent).toHaveLength(1);
    });
});
