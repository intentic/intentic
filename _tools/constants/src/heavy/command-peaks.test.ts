import { commandWords, familyCostBytes, learnedCostBytes, lineWords, startTicksOf } from "./command-peaks.mjs";

const GIB = 1024 ** 3;

// Which runs are one command, and so priced by one measured peak: what decides its size, and nothing else.
test.each([
    // Lines agents ran in the shinobi-society sandbox, whose test binary peaked at 7 to 13.5 GB: filters, environment,
    // wrappers, redirections and pipes are no part of it.
    ["cargo test -p integra-render --lib -- vfx_slots vfx_render", "cargo test --lib -p integra-render"],
    ["RUST_BACKTRACE=1 timeout --kill-after=10 600 cargo test --package=integra-render --lib 2>&1 | tail -40", "cargo test --lib -p integra-render"],
    ["env RUSTFLAGS=-Cdebuginfo=0 nice -n 10 cargo +nightly test -pintegra-render --lib > /tmp/out.log; echo done", "cargo test --lib -p integra-render"],
    ["INTENTIC_OFFLOAD=0 cargo test --manifest-path integra/Cargo.toml -p integra-render --no-fail-fast", "cargo test -p integra-render"],
    // What makes it bigger or smaller is, however it is spelled.
    ["cargo clippy --all --target x86_64-unknown-linux-gnu --features gpu", "cargo clippy --features gpu --target x86_64-unknown-linux-gnu --workspace"],
    ["cargo test -p x --release --test golden", "cargo test --release --test golden -p x"],
    // (2026-12-08) A command refused for memory is told to run with fewer jobs: that run is not the wider one, refused again.
    ["cargo test -p x -j 2", "cargo test -j 2 -p x"],
    ["cargo test --jobs=2 -p x", "cargo test -j 2 -p x"],
    ["cargo test -j2 -p x", "cargo test -j 2 -p x"],
    ["cargo test -p x -- filter --test-threads=2", "cargo test --test-threads 2 -p x"],
    ["cargo test -p x -- --test-threads 2 filter", "cargo test --test-threads 2 -p x"],
    // The queue's own wrappers come off.
    ["bash /usr/local/bin/queue-run --pool cargo --size targeted -- node /c/heavy-launch.cjs --parallel cargo -- /root/.cargo/bin/cargo check -p x", "cargo check -p x"],
    ["node /opt/heavy-exec.cjs /opt/heavy-shims timeout 110 pnpm turbo run build", "pnpm turbo run build"],
    // Any other program is its words up to `--`, a path in the checkout made relative, an id drawn for one run taken out.
    ["pnpm --filter @intentic/sandbox test src/room-socket -- --bail", "pnpm --filter @intentic/sandbox test src/room-socket"],
    ["bun test /work/intentic/_tools/a.test.ts 2>/dev/null", "bun test _tools/a.test.ts"],
    ["tsc --noEmit --tsBuildInfoFile /tmp/intentic-lsp/state/ab12.0f8fad5b-d9cb-469f-a165-70867728950e", "tsc --noEmit --tsBuildInfoFile /tmp/intentic-lsp/state/ab12"],
    [
        "queue-run --slots 2 lsp-diag -- nsenter --mount=/proc/1521362/ns/mnt --wdns=/work -- env -u PWD -u OLDPWD tsc --noEmit -p /work/intentic/_sandbox/sandbox/tsconfig.test.json",
        "nsenter tsc --noEmit -p _sandbox/sandbox/tsconfig.test.json",
    ],
    ["nsenter --target=77 --user --mount --setuid=1500 --wdns=/work -- setpriv --no-new-privs env -u PWD cargo test -p x some_filter", "nsenter cargo test -p x"],
    ["FOO=1 >/dev/null", undefined],
])("%s", (line, words) => {
    expect(commandWords(lineWords(line), "/work/intentic")).toBe(words);
});

test("a line splits as a shell would: quotes kept together, operators apart, `2>&1` one word", () => {
    expect(lineWords(`cargo test -p 'a b' "c d"&&echo x 2>&1|tail`)).toEqual(["cargo", "test", "-p", "a b", "c d", "&&", "echo", "x", "2>&1", "|", "tail"]);
});

test("a process's start is field 22 of its stat, past a command name that holds spaces and parentheses", () => {
    expect(startTicksOf("4242 (integra_render- (x)) S 1 4242 4242 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 987654 1000 10 18446744073709551615")).toBe(987_654);
    expect(startTicksOf("garbage")).toBeUndefined();
});

test.each<[what: string, rule: number, peak: number | undefined, limit: number | undefined, price: number]>([
    ["never measured, its rule's price", 0.5, undefined, 18, 0.5],
    ["measured lighter, its peak with the margin", 2, 1.2, 18, 1.38],
    ["measured far lighter, never under half its rule's price", 7, 0.3, 18, 3.5],
    ["measured heavier, its peak with the margin", 0.5, 8, 18, 9.2],
    ["an outlier past what the sandbox holds, the sandbox's limit", 0.5, 16, 18, 18],
    ["the same where nothing bounds it", 0.5, 16, undefined, 18.4],
    ["never measured, its rule's price past the limit, uncut", 20, undefined, 18, 20],
])("a command is priced: %s", (_what, rule, peak, limit, price) => {
    const bytes = learnedCostBytes(rule * GIB, peak === undefined ? undefined : peak * GIB, limit === undefined ? undefined : limit * GIB);
    expect(bytes / GIB).toBeCloseTo(price, 6);
});

test.each<[what: string, rule: number, peaks: number[], price: number | undefined]>([
    ["too few of its rule's commands measured to say", 0.5, [1, 1, 1, 1, 1, 1, 1], undefined],
    ["the three-quarter peak of them, whatever their order", 0.5, [8, 0.2, 0.3, 0.4, 0.5, 0.6, 1.1, 2], 1.1],
    ["never under half its rule's price", 7, [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1], 3.5],
    ["never past what the sandbox holds", 0.5, [30, 30, 30, 30, 30, 30, 30, 30], 18],
])("a command never measured is priced by its rule's others: %s", (_what, rule, peaks, price) => {
    const bytes = familyCostBytes(rule * GIB, peaks.map((peak) => peak * GIB), 18 * GIB);
    expect(bytes === undefined ? undefined : Number((bytes / GIB).toFixed(6))).toBe(price);
});
