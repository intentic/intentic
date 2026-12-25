import { CONFIG_SECRETS } from "./config.js";
import { testConfig } from "./testing.js";

const leaves = (value: unknown, path: string): string[] =>
    typeof value === `object` && value !== null ? Object.entries(value).flatMap(([key, held]) => leaves(held, path === `` ? key : `${path}.${key}`)) : [path];

// The boot log prints the whole config but for these: a credential whose field forgot its `secret` mark is printed too.
test(`every field named like a credential is masked in the boot log`, () => {
    const named = leaves(testConfig(), ``).filter((path) => /(?:secret|secretKey|token|apiKey|signingKey\w*|cookie|password|keyP8|serviceAccount)$/iu.test(path));
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((path) => !CONFIG_SECRETS.includes(path))).toEqual([]);
});
