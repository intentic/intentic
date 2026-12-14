import type { SecretFinding } from "@intentic/sandbox-contract/schemas/git/backup";
import { type AddedFile, COMMIT_MARK, findSecrets, isFixturePath, parsePatch, scanPatch } from "./backup-secrets.js";

// What the secret check finds in the lines a push adds, and what it passes over. Every credential here is assembled at
// run time from a prefix and characters a generator makes, so this file never holds a string that a repository's own
// secret scanner (or a host's push protection) would read as a real token.

// Characters a person would never type, the same on every run: an LCG walked over the alphabet.
const randomish = (length: number, alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", seed = 7): string => {
    let state = seed;
    let out = "";
    for (let at = 0; at < length; at++) {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        out += alphabet[Math.floor((state / 2_147_483_648) * alphabet.length)];
    }
    return out;
};
const HEX = "0123456789abcdef";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const file = (path: string, lines: readonly string[], options: { created?: boolean; commit?: string; start?: number } = {}): AddedFile => ({
    path,
    commit: options.commit,
    created: options.created ?? true,
    lines: lines.map((text, index) => ({ text, line: (options.start ?? 1) + index })),
});

const rulesIn = (files: readonly AddedFile[]): string[] => findSecrets(files).map((finding) => finding.rule);

// Neither the credential nor any eight characters of it appear anywhere in what a finding says.
const expectNoValue = (findings: readonly SecretFinding[], value: string): void => {
    const said = JSON.stringify(findings);
    for (let at = 0; at + 8 <= value.length; at++) {
        expect(said).not.toContain(value.slice(at, at + 8));
    }
};

const TOKENS: readonly (readonly [string, string])[] = [
    ["AWS access key", ["AK", "IA", randomish(16, UPPER)].join("")],
    ["GitHub token", ["gh", "p_", randomish(36)].join("")],
    ["GitHub token", ["gh", "o_", randomish(36, undefined, 11)].join("")],
    ["GitHub token", ["gh", "u_", randomish(36, undefined, 13)].join("")],
    ["GitHub token", ["gh", "s_", randomish(36, undefined, 17)].join("")],
    ["GitHub token", ["gh", "r_", randomish(36, undefined, 19)].join("")],
    ["GitHub token", ["github", "_pat_", randomish(22), "_", randomish(59, undefined, 23)].join("")],
    ["GitLab token", ["gl", "pat-", randomish(20, undefined, 29)].join("")],
    ["Slack token", ["xo", "xb-", "8302749165", "-", "5927384610293", "-", randomish(24, undefined, 31)].join("")],
    ["Stripe live key", ["sk", "_live_", randomish(24, undefined, 37)].join("")],
    ["Stripe live key", ["rk", "_live_", randomish(24, undefined, 41)].join("")],
    ["Anthropic key", ["sk", "-ant-", "api03-", randomish(93, undefined, 43)].join("")],
    ["OpenAI key", ["sk", "-proj-", randomish(64, undefined, 47)].join("")],
    ["OpenAI key", ["sk", "-", randomish(48, undefined, 53)].join("")],
    ["Google API key", ["AI", "za", randomish(35, undefined, 59)].join("")],
    ["SendGrid key", ["S", "G.", randomish(22, undefined, 61), ".", randomish(43, undefined, 67)].join("")],
    ["npm token", ["np", "m_", randomish(36, undefined, 71)].join("")],
    ["Twilio key", ["S", "K", randomish(32, HEX, 73)].join("")],
];

describe("token formats", () => {
    test.each(TOKENS)("a %s in source is found, and the finding holds no part of it", (rule, token) => {
        const findings = findSecrets([file("src/client.ts", [`export const key = "${token}";`], { commit: "0123456789abcdef0123456789abcdef01234567", start: 12 })]);
        expect(findings).toEqual([{ path: "src/client.ts", line: 12, rule, commit: "0123456" }]);
        expectNoValue(findings, token);
    });

    test("an AWS secret key is found by its name beside it", () => {
        const secret = randomish(40, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/+", 79);
        const findings = findSecrets([file("deploy/aws.ini", [`aws_secret_access_key = ${secret}`])]);
        expect(findings.map((finding) => finding.rule)).toEqual(["AWS secret key"]);
        expectNoValue(findings, secret);
    });

    test("a Twilio auth token is found by its name beside it", () => {
        expect(rulesIn([file("src/sms.py", [`TWILIO_AUTH_TOKEN = "${randomish(32, HEX, 83)}"`])])).toEqual(["Twilio key"]);
    });
});

describe("private keys", () => {
    const BEGIN = ["-----BEGIN", " RSA PRIVATE", " KEY-----"].join("");
    const body = randomish(64, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", 89);

    test("a key block is found on its BEGIN line", () => {
        expect(findSecrets([file("deploy/id_rsa", ["", BEGIN, body, body], { start: 4 })])).toEqual([{ path: "deploy/id_rsa", line: 5, rule: "private key" }]);
    });

    test("a key inside a JSON string, its body after an escaped newline, is found", () => {
        expect(rulesIn([file("keys/service-account.json", [`  "private_key": "${BEGIN}\\n${body}\\n"`])])).toEqual(["private key"]);
    });

    test("code that only looks for the marker is no finding", () => {
        expect(rulesIn([file("src/pem.ts", [`if (text.startsWith("${BEGIN}")) {`, "    return parse(text);"])])).toEqual([]);
    });
});

describe("passwords and secrets set in config", () => {
    const value = randomish(28, undefined, 97);

    test("a long random literal set to a secret's name in a config file is found, quoted or not", () => {
        expect(
            findSecrets([
                file("config/app.json", [`  "apiKey": "${value}",`]),
                file("deploy/values.yaml", [`  db_password: ${value}`]),
                file("src/settings.py", [`SECRET_KEY = '${value}'`]),
            ]).map((finding) => [finding.path, finding.rule]),
        ).toEqual([
            ["config/app.json", "password or secret"],
            ["deploy/values.yaml", "password or secret"],
            ["src/settings.py", "password or secret"],
        ]);
    });

    test("the same line in ordinary source is left to the token formats", () => {
        expect(rulesIn([file("src/app.ts", [`const apiKey = "${value}";`])])).toEqual([]);
    });

    test("short values, words, references and paths are not secrets", () => {
        expect(
            rulesIn([
                file("config/app.yaml", [
                    "password: hunter2",
                    "token_type: bearer",
                    "secret: my-super-secret-password",
                    "api_key: ${API_KEY}",
                    "client_secret: !vault encrypted",
                    "token: https://auth.example.org/oauth2/token/v1",
                    "secret: projects/acme-1234/secrets/db/versions/7",
                    "passwordMinLength: 12345678901234567",
                ]),
            ]),
        ).toEqual([]);
    });
});

describe("environment files", () => {
    const value = randomish(24, undefined, 101);

    test("a new .env holding values is one finding, at its first value", () => {
        expect(findSecrets([file("app/.env", ["# local", "PORT=3000", `DATABASE_URL=postgres://app:${value}@db:5432/app`, `SESSION=${value}`])])).toEqual([
            { path: "app/.env", line: 3, rule: ".env file" },
        ]);
        expect(rulesIn([file("ops/prod.env", ["MAIL_PASSWORD=Zq8-wT2-pLm"])])).toEqual([".env file"]);
    });

    test("one that holds only open settings, or nothing, is no finding", () => {
        expect(rulesIn([file(".env", ["PORT=3000", "NODE_ENV=production", "DEBUG=false", "API_URL=http://localhost:8080", "API_KEY=", 'TOKEN=""', "SECRET=changeme"])])).toEqual([]);
    });

    test("a template is work, and an environment file already tracked is the repository's own, read like any config", () => {
        expect(rulesIn([file(".env.example", [`API_KEY=${value}`]), file(".env.sample", [`API_KEY=${value}`])])).toEqual([]);
        expect(rulesIn([file(".env", ["MAIL_HOST=smtp.acme.org", "MAIL_USER=Zq8-wT2-pLm"], { created: false })])).toEqual([]);
        expect(rulesIn([file(".env", [`MAIL_PASSWORD=${value}`], { created: false })])).toEqual(["password or secret"]);
    });

    test("a token in one is found as that token, once", () => {
        const token = ["gh", "p_", randomish(36, undefined, 103)].join("");
        expect(rulesIn([file(".env.local", [`GITHUB_TOKEN=${token}`, "PORT=3000"])])).toEqual(["GitHub token"]);
    });
});

describe("stand-ins and fixtures", () => {
    test("placeholders are passed over wherever they are", () => {
        expect(
            rulesIn([
                file("README.md", [
                    ["export GITHUB_TOKEN=gh", "p_", "x".repeat(36)].join(""),
                    ["AK", "IA", "IOSFODNN7", "EXAMPLE"].join(""),
                    ["sk", "_live_", "your", "StripeKeyGoesHere123"].join(""),
                    ["gh", "p_", "1234567890abcdefghij", randomish(16, undefined, 107)].join(""),
                ]),
                file("config/app.yaml", ["api_key: your-api-key-here-0123456789", "password: <your-password-1234567>", "token: process.env.API_TOKEN_1234"]),
            ]),
        ).toEqual([]);
    });

    test("under a tests folder, a test's own token is passed over, and only token formats are looked for", () => {
        const fake = ["gh", "p_", "test", randomish(32, undefined, 109)].join("");
        const real = ["gh", "p_", randomish(36, undefined, 113)].join("");
        const BEGIN = ["-----BEGIN", " PRIVATE", " KEY-----"].join("");
        expect(
            findSecrets([
                file("test/fixtures/config.json", [`"token": "${fake}"`, `"password": "${randomish(28, undefined, 127)}"`]),
                file("src/api.test.ts", [`const token = "${fake}";`]),
                file("tests/keys/server.pem", [BEGIN, randomish(64, undefined, 131)]),
                file("tests/fixtures/.env", [`API_KEY=${randomish(28, undefined, 137)}`]),
                file("tests/client.spec.ts", [`const token = "${real}";`]),
            ]).map((finding) => [finding.path, finding.rule]),
        ).toEqual([["tests/client.spec.ts", "GitHub token"]]);
        expect(isFixturePath("src/__tests__/client.ts")).toBe(true);
        expect(isFixturePath("app/latest/client.ts")).toBe(false);
    });

    test("lockfiles, bundles and snapshots are not read", () => {
        const token = ["np", "m_", randomish(36, undefined, 139)].join("");
        expect(rulesIn(["pnpm-lock.yaml", "web/package-lock.json", "dist/app.min.js", "src/__snapshots__/a.test.ts.snap"].map((path) => file(path, [token])))).toEqual([]);
    });
});

describe("reading git's patch", () => {
    const token = ["gl", "pat-", randomish(20, undefined, 149)].join("");
    const first = "1111111111111111111111111111111111111111";
    const second = "2222222222222222222222222222222222222222";
    const patch = [
        `${COMMIT_MARK}${second}`,
        "",
        "diff --git a/src/app.ts b/src/app.ts",
        "index 1111111..2222222 100644",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -3 +3 @@ export {};",
        `-const old = "${token}";`,
        "+const old = process.env.TOKEN;",
        "@@ -10,0 +11,2 @@ export {};",
        "+// a comment",
        `+const key = "${token}";`,
        "diff --git a/logo.png b/logo.png",
        "new file mode 100644",
        "Binary files /dev/null and b/logo.png differ",
        `${COMMIT_MARK}${first}`,
        "",
        'diff --git "a/my dir/n\\tame.yml" "b/my dir/n\\tame.yml"',
        "new file mode 100644",
        "--- /dev/null",
        '+++ "b/my dir/n\\tame.yml"\t',
        "@@ -0,0 +1 @@",
        `+++token: ${token}`,
        "",
    ].join("\n");

    test("each finding carries its commit, its file as sent and the line there; removed lines are not read", () => {
        expect(scanPatch(patch)).toEqual([
            { path: "my dir/n\tame.yml", line: 1, rule: "GitLab token", commit: "1111111" },
            { path: "src/app.ts", line: 12, rule: "GitLab token", commit: "2222222" },
        ]);
    });

    test("a binary file adds no lines, and a diff with no commit has none to name", () => {
        expect(parsePatch(patch).map((added) => [added.path, added.created, added.lines.length])).toEqual([
            ["src/app.ts", false, 3],
            ["my dir/n\tame.yml", true, 1],
        ]);
        expect(scanPatch(patch.split("\n").filter((line) => !line.startsWith(COMMIT_MARK)).join("\n")).every((finding) => finding.commit === undefined)).toBe(true);
    });
});
