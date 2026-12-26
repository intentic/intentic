import { WORKSPACE_ROOT } from "@intentic/constants";
import type { ClassifiedInstall } from "../../../environment/runtime-installs.js";
import { classifyImageInstalls, projectInstallsOf } from "../agent-installs.js";

// Classification is the ledger's input; precision here is the ledger's meaning.

test.each<[string, ClassifiedInstall[]]>([
    ["apt-get install -y imagemagick", [{ kind: "apt", tool: "imagemagick" }]],
    [
        "sudo apt install ffmpeg jq",
        [
            { kind: "apt", tool: "ffmpeg" },
            { kind: "apt", tool: "jq" },
        ],
    ],
    ["apt-get -y -qq install --no-install-recommends p7zip-full", [{ kind: "apt", tool: "p7zip-full" }]],
    ["pip install pillow", [{ kind: "pip", tool: "pillow" }]],
    ["pip3 install --break-system-packages ziglang==0.11", [{ kind: "pip", tool: "ziglang", replaces: true }]],
    ["cargo install --locked cargo-xwin", [{ kind: "cargo", tool: "cargo-xwin" }]],
    ["cargo install cargo-zigbuild@1.2.0", [{ kind: "cargo", tool: "cargo-zigbuild" }]],
    ["rustup target add x86_64-pc-windows-msvc", [{ kind: "rustup-target", tool: "x86_64-pc-windows-msvc" }]],
    ["npx playwright install chromium", [{ kind: "playwright", tool: "chromium" }]],
    ["pnpm --filter @intentic/e2e exec playwright install chromium", [{ kind: "playwright", tool: "chromium" }]],
    ["npx playwright install", [{ kind: "playwright", tool: "chromium" }]],
    ["timeout 600 npx playwright install chromium", [{ kind: "playwright", tool: "chromium" }]],
    ["npm install -g typescript", [{ kind: "npm", tool: "typescript" }]],
    ["npm i -g @openai/codex@0.147.0", [{ kind: "npm", tool: "@openai/codex" }]],
    // A system prefix is where a global install goes anyway.
    ["npm install -g --prefix /usr/local/ typescript", [{ kind: "npm", tool: "typescript" }]],
    ["pnpm add --global vercel", [{ kind: "npm", tool: "vercel" }]],
    ["go install golang.org/x/tools/gopls@latest", [{ kind: "go", tool: "gopls" }]],
    ["gem install rails", [{ kind: "gem", tool: "rails" }]],
    ["pipx install ruff", [{ kind: "pipx", tool: "ruff" }]],
    ["curl -fsSL https://bun.sh/install | bash", [{ kind: "other", tool: "bun.sh" }]],
    ["dpkg -i /tmp/mytool_1.0_amd64.deb", [{ kind: "other", tool: "mytool" }]],
    // A real install still classifies when redirected, piped, or chained after a `cd`.
    ["npx playwright install chromium-headless-shell 2>&1 | tail -8", [{ kind: "playwright", tool: "chromium-headless-shell" }]],
    ["apt-get install -y -qq xdotool 2>&1 | tail -3; which xdotool", [{ kind: "apt", tool: "xdotool" }]],
    ["pip install --quiet zizmor 2>&1 | tail -3", [{ kind: "pip", tool: "zizmor" }]],
    ["rustup component add clippy 2>&1 | tail -1", [{ kind: "other", tool: "rustup-component-clippy" }]],
    ["apt-get install -y ffmpeg > /tmp/apt.log 2>/dev/null", [{ kind: "apt", tool: "ffmpeg" }]],
    ["(uvx --from zizmor zizmor --version || pip install zizmor)", [{ kind: "pip", tool: "zizmor" }]],
])("an install command names its tools: %s", (command, expected) => {
    expect(classifyImageInstalls(command)).toEqual(expected);
});

test.each([
    // Not installs at all.
    "rustup target list --installed",
    "cargo build --release",
    "apt-get install --dry-run nsis",
    "ls node_modules",
    "rg 'pnpm install' docs",
    "echo 'npm ci is the documented command'",
    // A venv pip is project scope, not image scope.
    "source .venv/bin/activate && pip install requests",
    // A requirements install is a project's dependency set, not a tool.
    "pip install -r requirements.txt",
    // A global removal is not an install.
    "npm uninstall -g typescript",
    // Inside another container: mutates that container's filesystem, not this one.
    "docker run --rm node:24 bash -c 'apt-get update && apt-get install -y tmux'",
    // A quoted argument is not a command: splitting on | or ; can turn a search pattern into an install.
    'rg -n "^FROM|^ARG NODE|apt-get install -y --no-install-recommends" _sandbox/sandbox/Dockerfile | head -20',
    'rg -n "irm |iex|curl.*\\| sh|SANDBOX_URL=" src/peers/redeem-codes.ts | head -10',
    "echo 'RUN apt-get update && apt-get install -y curl ca-certificates' > /tmp/frag",
    // A heredoc's lines are data to the shell, not commands it runs.
    "python3 - <<'PYEOF'\nsubprocess.run('apt-get install -y tmux')\nprint('pip install requests')\nPYEOF",
    // Into a folder of its own: never on this container's PATH, so no image step gives it back.
    "cd /tmp && npm install -g --prefix /tmp/oc2spike/gtest --no-audit @opencode/cli@2.0.26 >/dev/null 2>&1",
    "npm install --global --prefix=/tmp/intentic-opencode-global @opencode/cli@2.1.4",
    "cargo install --root out ripgrep",
    "pip install --target vendor requests",
])("what is not an image install of this container classifies as nothing: %s", (command) => {
    expect(classifyImageInstalls(command)).toEqual([]);
});

// The inner command survives unwrapping by the tmux hook.
test("a command already wrapped by tmux-run still classifies", () => {
    const wrapped = "/usr/local/bin/tmux-run agent-abc 'apt-get install -y ffmpeg' install-ffmpeg";
    expect(classifyImageInstalls(wrapped)).toEqual([{ kind: "apt", tool: "ffmpeg" }]);
});

// Every spelling of a project install is found, so the command gate's install rule reaches it (command-guard.test.ts).
test.each([
    "pnpm install",
    "npm install --save-dev vitest",
    "npm ci",
    "pnpm add zod",
    "pnpm --filter app update",
    "yarn remove zod",
    "bun install",
    "uv sync",
    "poetry install",
    "python3 -m venv .venv && .venv/bin/pip install pillow",
    "source .venv/bin/activate && pip install requests",
])("a project dependency mutation is found: %s", (command) => {
    expect(projectInstallsOf(command, "/work/app")).toHaveLength(1);
});

test.each([
    // The image's, not a project's.
    "npm install typescript --global",
    "npm install -g typescript",
    // Read, not run.
    "rg 'pnpm install' docs",
    "echo 'npm ci is the documented command'",
    "pnpm run install-hooks",
])("what is not a project install is not found as one: %s", (command) => {
    expect(projectInstallsOf(command, "/work/app")).toEqual([]);
});

// A wrapper, an option's value or a manager's own spelling does not hide an install from the rule that judges it.
test.each([
    "bash -c 'npm install x'",
    `sh -c "pnpm add x"`,
    "bash -lc 'pnpm install'",
    "time npm i",
    "command pnpm install",
    "exec npm i",
    "nohup npm i &",
    "xargs npm install",
    "xargs -n 1 npm install",
    "if npm i; then echo ok; fi",
    "{ npm i; }",
    "eval 'npm i'",
    "echo start; `npm i`",
    "yarn",
    "yarn --frozen-lockfile",
    "npm --registry https://r.example.com i x",
    "npm -w pkg i x",
    "npm --workspace pkg install x",
    "yarn workspace foo add bar",
    "npm --loglevel silent i",
    "pnpm --reporter silent i",
    "pnpm -w add x",
    "pnpm rebuild",
    "npm rebuild",
    "npm audit fix",
    "npm isntall x",
    "bun a x",
    "uv add requests",
    "uv remove requests",
    "uv pip install requests",
    "uv --directory svc sync",
    ".venv/bin/python -m pip install pillow",
    "source .venv/bin/activate && python3 -m pip install requests",
])("a project install behind a wrapper or an option is found: %s", (command) => {
    expect(projectInstallsOf(command, "/work/app")).toHaveLength(1);
});

test.each([
    // Nothing is installed.
    "npm i --dry-run",
    "pnpm add --help",
    "npm install -h",
    "yarn --version",
    "yarn run build",
    "yarn test",
    "uv run pytest",
    "uv add --dry-run requests",
    "time pnpm test",
    "command -v npm",
    "nohup pnpm dev &",
    "cargo add serde",
    // The image's, not a project's.
    "uv pip install --system requests",
    "python3 -m pip install requests",
])("what installs nothing, or installs into the image, is not a project install: %s", (command) => {
    expect(projectInstallsOf(command, "/work/app")).toEqual([]);
});

test("python's own pip, and uv's with --system, are image installs like pip itself", () => {
    expect(classifyImageInstalls("python3 -m pip install requests")).toEqual([{ kind: "pip", tool: "requests" }]);
    expect(classifyImageInstalls("uv pip install --system requests")).toEqual([{ kind: "pip", tool: "requests" }]);
    expect(classifyImageInstalls(".venv/bin/python -m pip install requests")).toEqual([]);
});

// The ledger drops a plain pip install of a package the image has (environment/image-python.ts), never one that may change it.
test("a pip install is marked where it may change a package that is already there", () => {
    const replaces = (command: string) => classifyImageInstalls(command).map((install) => install.replaces === true);
    for (const flag of ["-U", "-qU", "--upgrade", "--force-reinstall", "--ignore-installed"]) {
        expect(replaces(`pip install ${flag} pillow`)).toEqual([true]);
    }
    expect(replaces("pip install pillow 'requests>=2'")).toEqual([false, true]);
    expect(replaces("uv pip install --system --reinstall pillow")).toEqual([true]);
    expect(replaces("pip install -q --user pillow")).toEqual([false]);
    // Named twice in one command, the one that may change it counts.
    expect(replaces("pip install pillow || pip install -U pillow")).toEqual([true]);
});

// A `cd` in a subshell, a command substitution or before a `popd` does not move the shell for what follows.
const APP = `${WORKSPACE_ROOT}/app`;
test.each<[string, { dir: string; ecosystem: "node" | "python" }[]]>([
    [
        "(cd /tmp/scratch && pnpm install); pnpm install",
        [
            { dir: "/tmp/scratch", ecosystem: "node" },
            { dir: APP, ecosystem: "node" },
        ],
    ],
    ["(cd sub && ls); pnpm install", [{ dir: APP, ecosystem: "node" }]],
    [
        "pushd sub && npm i && popd && npm i",
        [
            { dir: `${APP}/sub`, ecosystem: "node" },
            { dir: APP, ecosystem: "node" },
        ],
    ],
    ['cd "$(git rev-parse --show-toplevel)" && pnpm install', [{ dir: APP, ecosystem: "node" }]],
    ["cd $REPO && pnpm install", [{ dir: APP, ecosystem: "node" }]],
    [
        "bash -c 'cd sub && npm i'; npm i",
        [
            { dir: `${APP}/sub`, ecosystem: "node" },
            { dir: APP, ecosystem: "node" },
        ],
    ],
])("an install is located where its own shell stands: %s", (command, expected) => {
    expect(projectInstallsOf(command, APP)).toEqual(expected);
});

test("a project install carried in the current tmux wrapper is still found", () => {
    const wrapped = "/usr/local/bin/tmux-run -c 'pnpm install' agent-abc 'nice bash -c pnpm-install' install";
    expect(projectInstallsOf(wrapped, "/work/app")).toEqual([{ dir: "/work/app", ecosystem: "node" }]);
});

test("an install after a test on the same line is still found: the first manager verb does not end the search", () => {
    expect(projectInstallsOf("pnpm test && pnpm install", "/work/app")).toEqual([{ dir: "/work/app", ecosystem: "node" }]);
});

// Where each install works decides what is prepared for it: the directory the shell stands in when it gets there.
test.each<[string, string, { dir: string; ecosystem: "node" | "python" }[]]>([
    ["npm install remotion", `${WORKSPACE_ROOT}/video`, [{ dir: `${WORKSPACE_ROOT}/video`, ecosystem: "node" }]],
    ["mkdir -p app && cd app && npm init -y && npm install zod", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/app`, ecosystem: "node" }]],
    ["cd /work/video && pnpm add remotion", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/video`, ecosystem: "node" }]],
    ["pnpm -C web add zod", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/web`, ecosystem: "node" }]],
    ["pnpm --dir=web install", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/web`, ecosystem: "node" }]],
    ["npm --prefix ../site ci", `${WORKSPACE_ROOT}/app`, [{ dir: `${WORKSPACE_ROOT}/site`, ecosystem: "node" }]],
    ["yarn --cwd api add left-pad", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/api`, ecosystem: "node" }]],
    ["cd ~ && pnpm install", `${WORKSPACE_ROOT}/app`, [{ dir: `${WORKSPACE_ROOT}/app`, ecosystem: "node" }]],
    ["uv sync --directory tools", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/tools`, ecosystem: "python" }]],
    ["cd svc && python3 -m venv .venv && .venv/bin/pip install pillow", WORKSPACE_ROOT, [{ dir: `${WORKSPACE_ROOT}/svc`, ecosystem: "python" }]],
    [
        "cd a && pnpm install && cd ../b && npm ci",
        WORKSPACE_ROOT,
        [
            { dir: `${WORKSPACE_ROOT}/a`, ecosystem: "node" },
            { dir: `${WORKSPACE_ROOT}/b`, ecosystem: "node" },
        ],
    ],
])("an install is located where it runs: %s", (command, cwd, expected) => {
    expect(projectInstallsOf(command, cwd)).toEqual(expected);
});
