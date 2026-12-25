import { detectProjects, managerFromPackageJson, recipeFor } from "./index.js";

test.each([
    [["package.json", "pnpm-lock.yaml"], "pnpm install"],
    [["package.json", "yarn.lock"], "yarn install"],
    [["package.json", "bun.lockb"], "bun install"],
    // A half-finished migration carrying both resolves rather than asking the user to arbitrate.
    [["package.json", "pnpm-lock.yaml", "package-lock.json"], "pnpm install"],
    [["package.json"], "npm install"],
    // Node wins over Python: package.json is the one the sandbox can act on.
    [["package.json", "pnpm-lock.yaml", "requirements.txt"], "pnpm install"],
    [["uv.lock", "pyproject.toml"], "uv sync"],
    [["poetry.lock", "pyproject.toml"], "poetry install"],
    [["requirements.txt"], "python3 -m venv .venv && .venv/bin/pip install -r requirements.txt"],
    [["README.md", "src"], undefined],
])("a folder with %j installs by: %s", (names, command) => {
    expect(recipeFor(names)?.command).toBe(command);
});

test("the packageManager field beats the lockfile: it's what the project declares, not what someone last ran", () => {
    expect(recipeFor(["package.json", "package-lock.json"], "pnpm")?.command).toBe("pnpm install");
});

test.each([
    [`{"packageManager":"pnpm@11.13.1+sha512.abc"}`, "pnpm"],
    [`{"packageManager":"rm -rf /"}`, undefined],
    [`{"packageManager":"@evil/pm@1"}`, undefined],
    [`{"packageManager":42}`, undefined],
    [`null`, undefined],
    [`not json`, undefined],
])("an unrecognized packageManager is ignored, not trusted, since its name becomes a shell command: %s", (text, manager) => {
    expect(managerFromPackageJson(text)).toBe(manager);
});

test("a monorepo installs once from its root, whatever order the drop's walk emitted", () => {
    const paths = ["app/_editor/web/package.json", "app/package.json", "app/pnpm-lock.yaml", "app/_platform/api/package.json"];
    expect(detectProjects(paths)).toEqual([{ dir: "app", recipe: expect.objectContaining({ manager: "pnpm" }) }]);
    expect(detectProjects([...paths, "package.json"]).map((project) => project.dir)).toEqual([""]);
});

test("unrelated projects side by side each get their own recipe, by their own packageManager field", () => {
    const paths = ["api/package.json", "api/package-lock.json", "web/package.json", "web/package-lock.json", "worker/uv.lock"];
    expect(detectProjects(paths, new Map([["api", "pnpm"]])).map((project) => [project.dir, project.recipe.manager])).toEqual([
        ["api", "pnpm"],
        ["web", "npm"],
        ["worker", "uv"],
    ]);
});
