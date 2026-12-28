import type { SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { keepSecretAnswer, secretNameOf } from "./secret-answer.js";

describe("secretNameOf", () => {
    test.each([
        ["Provide sudo password to clear old CI leftovers", "SUDO_PASSWORD"],
        ["Clear the old CI leftovers, which needs your sudo password", "SUDO_PASSWORD"],
        ["Sudo password for radarsu-worker", "SUDO_PASSWORD_RADARSU_WORKER"],
        ["What is the API key for the staging account?", "API_KEY_STAGING_ACCOUNT"],
        ["Your AWS secret access key", "AWS_SECRET_ACCESS_KEY"],
        ["Paste a new value for NPM_TOKEN", "NPM_TOKEN"],
        ["Podaj hasło do serwera", "HASLO_SERWERA"],
        ["Which account should it use?", "ACCOUNT_USE"],
        ["The 2nd line", "SECRET_2ND_LINE"],
        ["Card shop number?", "SECRET_CARD_SHOP_NUMBER"],
        ["請輸入密碼", "SECRET"],
        ["", "SECRET"],
    ])("%s is %s", (asked, name) => {
        expect(secretNameOf(asked)).toBe(name);
    });
});

const harness = ({ taken = [], guard = async () => undefined }: { readonly taken?: readonly string[]; readonly guard?: () => Promise<void> } = {}) => {
    const steps: string[] = [];
    const notes: SecretAbout[] = [];
    const names = [...taken];
    const keep = keepSecretAnswer({
        names: async () => [...names],
        guard: async (name) => {
            await guard();
            steps.push(`guard ${name}`);
        },
        keep: async (name, value) => {
            names.push(name);
            steps.push(`keep ${name}=${value}`);
        },
        note: async (_name, about) => void notes.push(about),
        now: () => 7,
    });
    return { keep, steps, notes };
};
const asked = "Sudo password for the build box";

describe("a secret given as an answer", () => {
    test("is guarded before it is stored, and noted as asked for by its conversation", async () => {
        const { keep, steps, notes } = harness();
        expect(await keep({ conversationId: "c1", asked, value: "hunter2" })).toBe("SUDO_PASSWORD_BUILD_BOX");
        expect(steps).toEqual(["guard SUDO_PASSWORD_BUILD_BOX", "keep SUDO_PASSWORD_BUILD_BOX=hunter2"]);
        expect(notes).toEqual([{ how: "asked", at: 7, conversation: "c1", where: asked }]);
    });

    test("never replaces one that is stored, and two given at once are two", async () => {
        const { keep } = harness({ taken: ["sudo_password_build_box"] });
        const give = (value: string) => keep({ conversationId: "c1", asked, value });
        expect(await Promise.all([give("a"), give("b")])).toEqual(["SUDO_PASSWORD_BUILD_BOX_2", "SUDO_PASSWORD_BUILD_BOX_3"]);
    });

    test("is not stored where its guard cannot be set, and the next one still is", async () => {
        let broken = true;
        const { keep, steps } = harness({
            guard: async () => {
                if (broken) {
                    throw new Error("the guards could not be read");
                }
            },
        });
        await expect(keep({ conversationId: "c1", asked, value: "a" })).rejects.toThrow("the guards could not be read");
        expect(steps).toEqual([]);
        broken = false;
        expect(await keep({ conversationId: "c1", asked, value: "b" })).toBe("SUDO_PASSWORD_BUILD_BOX");
    });
});
