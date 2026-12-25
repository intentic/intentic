import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutOf, lineSignature, namedSignature, queuedSignature } from "./command-peaks.mjs";

// Which repository a command ran in, read off real `.git` pointers: a clone at `clone`, and a worktree of it whose pointer
// leads into a shared git directory elsewhere, as this sandbox lays out a conversation's checkout.
let dir: string;
let clone: string;
let worktree: string;
let proc: string;

const put = (path: string, text: string): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
};

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "command-peaks-"));
    clone = join(dir, "work", "game");
    worktree = join(dir, "worktrees", "c1", "game");
    mkdirSync(join(clone, ".git"), { recursive: true });
    mkdirSync(join(clone, "tools"), { recursive: true });
    const gitDir = join(dir, "gits", "game", "worktrees", "c1");
    put(join(gitDir, "commondir"), "../..\n");
    put(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    mkdirSync(join(worktree, "integra", "src"), { recursive: true });
    proc = join(dir, "proc");
    const argv = ["/usr/bin/bash", "/usr/local/bin/queue-run", "--pool", "cargo", "--", "cargo", "test", "-p", "render", "--lib", "--", "vfx"];
    put(join(proc, "77", "cmdline"), `${argv.join("\0")}\0`);
    put(join(proc, "77", "stat"), "77 (bash) S 1 77 77 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 5551212 1000 10 0");
    put(join(proc, "78", "cmdline"), "/usr/bin/bash\0/usr/local/bin/tmux-run\0--\0cargo\0test\0");
    put(join(proc, "78", "stat"), "78 (bash) S 1 78 78 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 5 1000 10 0");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a repository is named by its git directory, so a clone and a worktree of it are one", () => {
    expect(checkoutOf(clone)).toEqual({ repo: "game", root: clone, dir: "" });
    expect(checkoutOf(join(worktree, "integra", "src"))).toEqual({ repo: "game", root: worktree, dir: "integra/src" });
    expect(checkoutOf(dir)).toBeUndefined();
});

test("queue-run's process names the command it runs and its start, keyed the same from every checkout of the repository", () => {
    const words = "cargo test --lib -p render";
    expect(queuedSignature(77, "cargo-verify", { proc, cwd: clone })).toEqual({ key: `cargo-verify @game: ${words}`, command: words, start: 5_551_212 });
    expect(queuedSignature(77, "cargo-verify", { proc, cwd: worktree })?.key).toBe(`cargo-verify @game: ${words}`);
    expect([78, 79].map((pid) => queuedSignature(pid, "cargo-verify", { proc, cwd: clone }))).toEqual([undefined, undefined]);

    expect(namedSignature(77, "learned @x: python3 a.py", "python3 a.py", { proc })).toEqual({ key: "learned @x: python3 a.py", command: "python3 a.py", start: 5_551_212 });
    expect([namedSignature(77, undefined, "c", { proc }), namedSignature(79, "k", "c", { proc })]).toEqual([undefined, undefined]);
});

// (2026-11-25) A `python3` at 3.5 GiB and the repository's own binaries at 2.4 GiB, each from an agent's own line, were
// priced at nothing: such a line is named whole.
describe("an agent's whole line", () => {
    test("is keyed by the repository and folder it ran in, a leading `cd` followed, whichever worktree ran it", () => {
        const here = lineSignature("python3 tools/gen.py --all 2>&1 | tail -40", clone);
        expect(here).toEqual({ key: "learned @game: python3 tools/gen.py --all", command: "python3 tools/gen.py --all" });
        expect(lineSignature(`cd ${worktree} && python3 tools/gen.py --all > /tmp/gen.log`, dir)).toEqual(here);
        expect(lineSignature("cd tools\npython3 gen.py", clone)?.key).toBe("learned @game/tools: python3 gen.py");
    });

    test("names every command of it, a binary by its name, without filters, builtins or the environment", () => {
        expect(lineSignature("cargo build -p game && RUST_LOG=info ./target/debug/assets bake --all | tee /tmp/o; echo done", clone)?.command).toBe(
            "cargo build -p game && assets bake --all",
        );
        expect(["echo hi", "cd /tmp", "FOO=1", "", "export X=1; sleep 5 | tail"].map((line) => lineSignature(line, clone))).toEqual(Array.from({ length: 5 }, () => undefined));
    });

    test("names a heredoc by its body, so two scripts fed to one interpreter are two commands", () => {
        const fed = (script: string): string | undefined => lineSignature(`python3 - <<'EOF'\n${script}\nEOF`, clone)?.command;
        expect(fed("print(1)")).toMatch(/^python3 - heredoc:[0-9a-f]{10}$/u);
        expect(fed("print(1)")).toBe(fed("print(1)"));
        expect(fed("print(2)")).not.toBe(fed("print(1)"));
    });
});
