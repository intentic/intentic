import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { HANDS_OFF_PUSH_REFUSAL, stashRefusal, walkRefusal } from "./shared-sandbox-hazards.js";
import { sharedHazardOf, sharedSandboxOutcome } from "./shared-sandbox-refusals.js";

// A walk of `/`, `/history` or a home, and a change to the shared stash, read off the words a shell would run: every
// spelling the transcripts show and the ones a parser could miss, against the commands that only look like one.

const WORK = `${WORKSPACE_ROOT}/intentic`;
const WORKTREES = `${HISTORY_ROOT}/worktrees`;

const walked = (command: string, cwd: string = WORK): string | undefined => {
    const hazard = sharedHazardOf(command, cwd);
    return hazard?.kind === "walk" ? hazard.resolved : undefined;
};

const stashed = (command: string): string | undefined => {
    const hazard = sharedHazardOf(command, WORK);
    return hazard?.kind === "stash" ? hazard.action : undefined;
};

describe("walks", () => {
    test("the transcripts' own: a skill hunted from the root", () => {
        expect(walked("find / -maxdepth 6 -path /proc -prune -o -name SKILL.md -print 2>/dev/null | head -5")).toBe("/");
        expect(walked("find / -name SKILL.md 2>/dev/null")).toBe("/");
        expect(walked("find / -type f -name '*.md' -path '*skills*' 2>/dev/null | head")).toBe("/");
    });

    test("every walker from every shared root", () => {
        const roots: [string, string][] = [
            ["/", "/"],
            ["//", "/"],
            ["/.", "/"],
            ["/*", "/"],
            [HISTORY_ROOT, HISTORY_ROOT],
            [`${HISTORY_ROOT}/`, HISTORY_ROOT],
            [WORKTREES, WORKTREES],
            [`${WORKTREES}/*`, WORKTREES],
            [`${HISTORY_ROOT}/*`, HISTORY_ROOT],
            ["~", "/root"],
            ["~/", "/root"],
            ["$HOME", "/root"],
            ["${HOME}", "/root"],
            ["/root", "/root"],
            ["/home/agent", "/home/agent"],
            ["/home", "/home"],
        ];
        for (const [spelled, resolved] of roots) {
            for (const command of [
                `find ${spelled} -name x`,
                `du -sh ${spelled}`,
                `du -d 1 ${spelled}`,
                `rg --files ${spelled}`,
                `rg -l needle ${spelled}`,
                `grep -rn needle ${spelled}`,
                `grep -R needle ${spelled}`,
                `fd SKILL.md ${spelled}`,
                `tree ${spelled}`,
                `ls -R ${spelled}`,
                `ls -laR ${spelled}`,
            ]) {
                expect(walked(command), command).toBe(resolved);
            }
        }
    });

    test("in a compound command, a group, a substitution, behind a prefix or inside a shell's -c", () => {
        for (const command of [
            "cd /work && find / -name x",
            "ls; find / -name x",
            "true || find / -name x",
            "echo start & du -sh /",
            "(find / -name x)",
            "echo $(find / -name SKILL.md | head -1)",
            "cat `find / -name SKILL.md`",
            "diff <(find / -name a) b.txt",
            "sudo find / -name x",
            "sudo -u root find / -name x",
            "nice -n 19 du -sh /",
            "ionice -c3 du -sh /",
            "timeout 60 find / -name x",
            "timeout -s KILL 60 find / -name x",
            "env -i PATH=/usr/bin find / -name x",
            "LC_ALL=C find / -name x",
            "time find / -name x",
            "/usr/bin/find / -name x",
            "\\find / -name x",
            "quiet -- du -sh /",
            "base run find / -name x",
            "watch -n 5 du -sh /",
            "watch 'du -sh /'",
            "bash -c 'find / -name SKILL.md'",
            "bash -lc \"cd / && find . -name x\"",
            "sh -c 'find / -name x'",
            "sudo bash -c 'du -sh /'",
            "zsh -o pipefail -c 'rg --files / | rg SKILL'",
            "su root -c 'find / -name x'",
            "eval find / -name x",
            "find -L / -name x",
            "find / /work -name x",
        ]) {
            expect(walked(command), command).toBe("/");
        }
    });

    test("a relative path, or a walker's default, read from where the shell stands", () => {
        expect(walked("find . -name x", "/")).toBe("/");
        expect(walked("find -name x", "/")).toBe("/");
        expect(walked("rg needle", "/history")).toBe("/history");
        expect(walked("du -sh ../..", WORK)).toBe("/");
        expect(walked("cd / && find . -name x")).toBe("/");
        expect(walked("cd /; rg --files")).toBe("/");
        expect(walked("cd && find . -name x")).toBe("/root");
        expect(walked("cd ~ && du -sh .")).toBe("/root");
        expect(walked("cd /history/worktrees && du -sh *")).toBe("/history/worktrees");
        expect(walked("(cd / && find . -name x)")).toBe("/");
        expect(walked("pushd / && find . -name x")).toBe("/");
        expect(walked("fd --base-directory / SKILL.md")).toBe("/");
        expect(walked("fd SKILL.md --search-path /")).toBe("/");
    });

    test("a depth past two is no bound", () => {
        expect(walked("find / -maxdepth 3 -name x")).toBe("/");
        expect(walked("rg --max-depth 5 --files /")).toBe("/");
        expect(walked("tree -L 4 /")).toBe("/");
        expect(walked("fd -d 3 x /")).toBe("/");
        expect(walked("find ~ -maxdepth 4 -name SKILL.md")).toBe("/root");
    });

    test("a shallow look, a named folder, or a walk elsewhere goes through", () => {
        for (const command of [
            "ls /",
            "ls -la /",
            "ls -la ~",
            "ls /history/worktrees",
            "find / -maxdepth 1",
            "find / -maxdepth 2 -name '*.md'",
            "find / -mindepth 1 -maxdepth 1 -type d",
            "find ~ -maxdepth 2 -name SKILL.md",
            "rg --max-depth 2 --files /",
            "rg -d1 --files /",
            "rg --max-depth=2 --files /",
            "fd -d 2 x /",
            "tree -L 2 /",
            "tree -aL 1 /",
            "find ./ -name x",
            "find . -name x",
            "find -name x",
            "rg needle",
            "rg foo /work/x/",
            "rg --files /work",
            "rg --files /work | rg SKILL",
            "rg --files /root/.claude/skills",
            "find /root/.claude/skills /work/.agents/skills -name SKILL.md",
            "find ~/.claude -name SKILL.md",
            "find ${HOME}/.claude -name SKILL.md",
            "du -sh /work /tmp",
            "du -sh /usr/*",
            "du -sh /history/conversations",
            "du -sh /history/worktrees/some-conversation",
            "find /history/worktrees/some-conversation -name x",
            "find /usr /etc -name '*.conf'",
            "cd /tmp && find . -name x",
            "cd / && ls",
            "cd /; cd /work; find . -name x",
            "(cd /; ls) && find . -name x",
            "grep needle /etc/hosts",
            "grep -n / src/file.ts",
            "df -h /",
            "stat /",
        ]) {
            expect(sharedHazardOf(command, WORK), command).toBeUndefined();
        }
    });

    // 2026-12-22, from the transcripts: each was refused as a walk of the folder its glob or placeholder sits in.
    test("a glob that names files, or a name a pipe fills in, is not a walk of the folder it stands in", () => {
        for (const command of [
            "rg -n autoResumeOnRestart /history/*.json /work/.intentic/*.json",
            "cd /history && rg -l needle *.jsonl",
            "grep -rln 'shell/browser.rs' /history/worktrees/*/intentic/_editor/desktop-app/README.md",
            "printf '%s\\n' trash blobs gits | xargs -P 3 -I{} timeout 50 nice -n 10 du -xsh \"/history/{}\"",
            "cd /history && printf '%s\\n' trash blobs | xargs -I{} du -sh {}",
        ]) {
            expect(sharedHazardOf(command, WORK), command).toBeUndefined();
        }
        // Folders still, whatever else the glob holds: each of these reads whole checkouts.
        expect(walked("rg needle /history/worktrees/*/intentic")).toBe("/history/worktrees");
        expect(walked("du -sh /history/worktrees/*/node_modules/.pnpm")).toBe("/history/worktrees");
        expect(walked("du -sh /history/{worktrees,trash}")).toBe("/history");
        expect(walked("ls /history/worktrees | xargs -I{} du -sh /history/worktrees/{}")).toBe("/history/worktrees");
        expect(walked("ls /history/worktrees | xargs -I{} rg needle /history/worktrees/{}/intentic")).toBe("/history/worktrees");
    });

    test("a `/` that is a pattern, a message or a quoted string, not a path, is not a walk", () => {
        for (const command of [
            "rg '/' src",
            "rg \"foo /\" .",
            "rg -e / src",
            "grep -r '/' src",
            "grep -rn \"a / b\" src",
            "grep -r -e / src",
            "fd -g '*/' src",
            "find . -path '/' -prune",
            "find . -path /proc -prune -o -name x",
            "echo 'find / -name x'",
            "echo \"du -sh /\"",
            "git commit -m 'stop find / walks'",
            "printf '%s\\n' 'rg --files /'",
            "cat <<'EOF'\nfind / -name x\nEOF",
            "ssh host find / -name x",
            "devices exec rog -- find / -name x",
            "docker exec box find / -name x",
            "command -v find",
            "rg --help",
            "rg --type-list",
            "find /work -name x -exec grep -l y {} +",
        ]) {
            expect(sharedHazardOf(command, WORK), command).toBeUndefined();
        }
    });

    test("an unknown working directory or a variable is not guessed at", () => {
        expect(sharedHazardOf("find . -name x")).toBeUndefined();
        expect(sharedHazardOf("cd - && find . -name x", WORK)).toBeUndefined();
        expect(sharedHazardOf("find $DIR -name x", WORK)).toBeUndefined();
        expect(sharedHazardOf("find \"$(pwd)\" -name x", WORK)).toBeUndefined();
        // A pipe may hand the walker its operands (`xargs`, which the tokenizer reads off) or be what it searches.
        expect(sharedHazardOf("echo x | rg needle", "/")).toBeUndefined();
    });
});

describe("stash", () => {
    test("every change to the stash, however git is reached", () => {
        const changes: [string, string][] = [
            ["git stash", "push"],
            ["git stash -u", "push"],
            ["git stash -m wip", "push"],
            ["git stash -- src/a.ts", "push"],
            ["git stash push -m wip", "push"],
            ["git stash save wip", "save"],
            ["git stash pop", "pop"],
            ["git stash pop stash@{1}", "pop"],
            ["git stash apply", "apply"],
            ["git stash drop", "drop"],
            ["git stash clear", "clear"],
            ["git stash store -m x abc123", "store"],
            ["git stash branch topic", "branch"],
            ["git -C intentic stash", "push"],
            ["git -C /work/intentic stash pop", "pop"],
            ["git -c core.pager=cat stash pop", "pop"],
            ["git --git-dir=.git --work-tree . stash apply", "apply"],
            ["git --no-pager stash pop", "pop"],
            ["sudo git stash pop", "pop"],
            ["/usr/bin/git stash pop", "pop"],
            ["git stash && pnpm test && git stash pop", "push"],
            ["git stash list && git stash pop", "pop"],
            ["(cd intentic && git stash)", "push"],
            ["bash -c 'git stash pop'", "pop"],
            ["base run git stash pop", "pop"],
        ];
        for (const [command, action] of changes) {
            expect(stashed(command), command).toBe(action);
        }
    });

    test("reading the stash, or only naming it, goes through", () => {
        for (const command of [
            "git stash list",
            "git stash show",
            "git stash show -p stash@{0}",
            "git -C intentic stash list",
            "git stash create",
            "git stash -h",
            "git stash --help",
            "git help stash",
            "git log --grep=stash",
            "git commit -m 'git stash pop'",
            "echo git stash pop",
            "rg 'git stash' src",
            "git diff > /tmp/wip.patch",
        ]) {
            expect(sharedHazardOf(command, WORK), command).toBeUndefined();
        }
    });
});

// 2026-12-22: a stray `fuser -k /dev/null` ended the sandbox and nine other conversations' turns.
describe("kill", () => {
    const killed = (command: string, cwd: string = WORK): string | undefined => {
        const hazard = sharedHazardOf(command, cwd);
        return hazard?.kind === "kill" ? hazard.path : undefined;
    };

    test("ending whatever has a file open that everything has open is caught, however it is spelled", () => {
        expect(killed("fuser -k /dev/null")).toBe("/dev/null");
        expect(killed("fuser -k 47393/tcp /dev/null 2>&1")).toBe("/dev/null");
        expect(killed("fuser -vkTERM /dev/null")).toBe("/dev/null");
        expect(killed("fuser --kill -9 /dev/urandom")).toBe("/dev/urandom");
        expect(killed("sudo timeout 5 fuser -km /")).toBe("/");
        expect(killed(`bash -c 'cd /tmp; fuser -k ${WORKSPACE_ROOT}'`)).toBe(WORKSPACE_ROOT);
        expect(killed("cd .. && fuser -k .")).toBe(".");
    });

    test("a port, a file of one's own, or only asking who has it open goes through", () => {
        for (const command of [
            "fuser -k 47393/tcp 2>/dev/null; sleep 1",
            "fuser -k 47161/tcp >/dev/null 2>&1",
            "fuser -k 4391/tcp &> /dev/null",
            "fuser -k 4391/tcp </dev/null",
            "fuser -k -n tcp 8080",
            "fuser -k /tmp/rig/server.log",
            "fuser /dev/null",
            "fuser -v /",
            "echo fuser -k /dev/null",
            "rg 'fuser -k /dev/null' src",
        ]) {
            expect(sharedHazardOf(command, WORK), command).toBeUndefined();
        }
    });

    test("the refusal says what it would have ended and what to name instead", () => {
        const outcome = sharedSandboxOutcome("fuser -k /dev/null", WORK);
        expect(outcome).toMatchObject({ allow: false, reason: expect.stringContaining("every other conversation's work") });
        expect(outcome).toMatchObject({ reason: expect.stringContaining("fuser -k <port>/tcp") });
    });
});

// A push, looked for only in a turn's own checkout of a hands-off sandbox (HazardScope.push): every other turn pushes as
// it always did.
describe("push", () => {
    const HANDS_OFF_CHECKOUT = { push: true };
    const pushed = (command: string): boolean => sharedHazardOf(command, WORK, HANDS_OFF_CHECKOUT)?.kind === "push";

    test("every push, however git is reached, where the scope asks for it", () => {
        for (const command of [
            "git push",
            "git push origin agent/c1",
            "git push -u origin HEAD",
            "git push --force-with-lease",
            "git -C intentic push",
            "git -c push.default=current push",
            "git --no-pager push origin main",
            "sudo git push",
            "/usr/bin/git push",
            "git add -A && git commit -m wip && git push",
            "(cd intentic && git push)",
            "bash -c 'git push origin HEAD'",
            "timeout 60 git push",
        ]) {
            expect(pushed(command), command).toBe(true);
        }
    });

    // On 2026-12-24 a clone in /tmp of a repository this sandbox does not keep, whose push the owner had approved, was
    // refused and told the push happens as the turn ends. Nothing would have sent it.
    test("a push of a repository the sandbox does not keep is none", () => {
        for (const command of [
            "cd /tmp/clone && git push origin HEAD:main",
            "git -C /tmp/clone push origin main",
            "git -C /tmp -C clone push",
            "(cd /tmp/clone && git -c http.extraheader=x push)",
            "git clone -q https://github.com/o/r.git /tmp/r && cd /tmp/r && git commit -qm x && git push",
            "bash -c 'cd /tmp/clone && git push'",
            "cd /tmp && git --git-dir=clone/.git --work-tree clone push",
            // Not the workspace, only spelled like it.
            `cd ${WORKSPACE_ROOT}-copy && git push`,
        ]) {
            expect(sharedHazardOf(command, WORK, HANDS_OFF_CHECKOUT), command).toBeUndefined();
        }
    });

    test("a push that comes back to a kept repository, or does not say where it runs, is one", () => {
        for (const command of [
            "cd /tmp/clone && git status; cd /work/intentic && git push",
            "(cd /tmp/clone && git push); git push",
            "cd /tmp && git -C /work/intentic push",
            "git -C /tmp -C /work push",
            "git -C /tmp/../work push",
            `git -C ${WORKTREES}/other/intentic push`,
            "cd /tmp && git --git-dir=/work/intentic/.git push",
            "cd /tmp && git --git-dir /history/gits/root push",
            "cd /tmp && git --work-tree /work push",
            'cd "$CLONE" && git push',
            'git -C "$CLONE" push',
            "cd /tmp && cd - && git push",
        ]) {
            expect(pushed(command), command).toBe(true);
        }
        expect(sharedHazardOf("git push", undefined, HANDS_OFF_CHECKOUT)?.kind).toBe("push");
    });

    test("a push only named, or asked for its help, is none", () => {
        for (const command of ["git push -h", "git push --help", "git help push", "echo git push", "git log --grep=push", "git commit -m 'git push'", "rg 'git push' src", "git stash list"]) {
            expect(sharedHazardOf(command, WORK, HANDS_OFF_CHECKOUT), command).toBeUndefined();
        }
    });

    test("anywhere else, a push is no hazard at all", () => {
        for (const scope of [undefined, { push: false }]) {
            expect(sharedHazardOf("git push origin main", WORK, scope)).toBeUndefined();
            expect(sharedSandboxOutcome("git push origin main", WORK, scope)).toBeUndefined();
        }
        // The two every turn is refused stay refused, whatever the scope.
        expect(sharedHazardOf("git stash pop && git push", WORK, HANDS_OFF_CHECKOUT)?.kind).toBe("stash");
    });

    test("a refused push is told the sandbox backs up by itself, and where to see how it stands", () => {
        const outcome = sharedSandboxOutcome("git push origin HEAD", WORK, HANDS_OFF_CHECKOUT);
        expect(outcome).toEqual({ allow: false, reason: HANDS_OFF_PUSH_REFUSAL });
        for (const said of ["backs up by itself when your turn ends", "before it is accepted", "`backup status`", "`git -C /tmp/<clone> push`"]) {
            expect(HANDS_OFF_PUSH_REFUSAL).toContain(said);
        }
    });
});

describe("refusals", () => {
    test("a walk is told what it walked, why it costs the others, and where to look instead", () => {
        const outcome = sharedSandboxOutcome("find / -maxdepth 6 -name SKILL.md", WORK);
        expect(outcome?.allow).toBe(false);
        const reason = outcome?.allow === false ? outcome.reason : "";
        for (const said of ["`find /` walks the whole filesystem", WORKTREES, "every conversation's checkout", `rg --files ${WORKSPACE_ROOT}`, "/root/.claude/skills/<name>/SKILL.md`, this workspace's own included", "agents find", "find / -maxdepth 2"]) {
            expect(reason).toContain(said);
        }
    });

    test("a home walk is told about the home, not the worktrees", () => {
        const hazard = sharedHazardOf("du -sh ~", WORK);
        expect(hazard?.kind).toBe("walk");
        const reason = hazard?.kind === "walk" ? walkRefusal(hazard) : "";
        expect(reason).toContain("`du ~` walks the home directory");
        expect(reason).not.toContain("3.2 GB");
    });

    test("a stash is told why and handed the patch to save instead", () => {
        const hazard = sharedHazardOf("git stash pop", WORK);
        const reason = hazard?.kind === "stash" ? stashRefusal(hazard) : "";
        for (const said of ["`git stash pop`", "refs/stash", "git diff HEAD > /tmp/<name>.patch", "git apply /tmp/<name>.patch", "base run", "`git stash list`"]) {
            expect(reason).toContain(said);
        }
    });

    test("anything else is no refusal", () => {
        expect(sharedSandboxOutcome("rg --files /work | rg SKILL", WORK)).toBeUndefined();
    });
});
