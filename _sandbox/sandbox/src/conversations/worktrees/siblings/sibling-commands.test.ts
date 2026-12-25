import { siblingsWritten } from "./sibling-commands.js";

const REPOS = ["beta", "projects/site", "web"];
const written = (command: string, cwd = "/work"): string[] => siblingsWritten(command, cwd, "/work", REPOS);

test.each([
    "cat /work/beta/a.ts | head -20",
    "cd beta && git log --oneline -5 && git -C /work/web status --short",
    "rg -n 'x => y' beta web 2>/dev/null | sort | uniq -c",
    "grep -r foo /work/beta > /dev/null 2>&1; echo $?",
    "find web -name '*.ts' | xargs wc -l",
    "sed -n '1,40p' beta/src/index.ts",
])("reading in a sibling asks for no checkout: %s", (command) => {
    expect(written(command)).toEqual([]);
});

test.each([
    ["sed -i 's/a/b/' beta/a.ts", ["beta"]],
    ["echo x > /work/beta/a.ts", ["beta"]],
    ["cat a.txt >> beta/a.txt", ["beta"]],
    ["cd projects/site && pnpm test", ["projects/site"]],
    ["git -C web commit -m 'x'", ["web"]],
    ["find beta -name '*.tmp' -delete", ["beta"]],
    ["cp beta/a.ts web/a.ts", ["beta", "web"]],
    ["python3 - <<'EOF'\nopen('/work/beta/a.ts', 'w').write('x')\nEOF", ["beta"]],
    ["cd /work && FOO=1 make -C web build", ["web"]],
])("a command that does more names where it may write: %s", (command, repos) => {
    expect(written(command)).toEqual(repos);
});

test("a command standing in a sibling writes there, by whatever name; one that names no sibling writes in none", () => {
    expect(written("pnpm install", "/work/beta/packages/a")).toEqual(["beta"]);
    expect(written("touch ../web/x", "/work/alpha")).toEqual(["web"]);
    expect(written("touch beta.txt website/x /work/betas/x")).toEqual([]);
    expect(written("pnpm install", "/work/alpha")).toEqual([]);
});
