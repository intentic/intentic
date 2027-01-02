import { createSandboxLinks, type PairedSandbox } from "../browser/sandbox-links.js";
import { addressOf } from "../browser/tools.js";

const SANDBOX_COUNT = 10;
const LOOKUPS = 500;

test(`addressOf reuses cached paired sandbox origins instead of re-parsing every sandbox URL per call`, () => {
    let urlReads = 0;
    const sandboxes: PairedSandbox[] = Array.from({ length: SANDBOX_COUNT }, (_, index) => {
        const value = `http://127.0.0.1:${10_000 + index}/path`;
        return {
            get url() {
                urlReads += 1;
                return value;
            },
            token: `tok-${index}`,
        };
    });
    const links = createSandboxLinks({
        ask: () => Promise.resolve({}),
        version: `1.500.0`,
        log: () => undefined,
    });
    try {
        links.follow(sandboxes);
        urlReads = 0;

        let allowed = 0;
        let refused = 0;
        for (let index = 0; index < LOOKUPS; index += 1) {
            const parsed = addressOf({ sandboxes: links.origins }, `shop-${index % 5}.example/item/${index}`);
            if (parsed.protocol === `https:`) {
                allowed += 1;
            }
        }
        try {
            addressOf({ sandboxes: links.origins }, `http://127.0.0.1:10003/chat`);
        } catch {
            refused += 1;
        }
        expect(allowed).toBe(LOOKUPS);
        expect(refused).toBe(1);
        expect(links.origins()).toHaveLength(SANDBOX_COUNT);
        expect(links.origins()[3]).toBe(`http://127.0.0.1:10003`);

        const result = `allowed=${allowed} refused=${refused} origins=${links.origins().length}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-browser-url ${urlReads} ${result}\n`);
        } else {
            expect(urlReads).toBe(0);
        }
    } finally {
        links.close();
    }
});
