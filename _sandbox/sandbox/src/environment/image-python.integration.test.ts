import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyImageInstalls } from "../agent/providers/agent-installs.js";
import { withoutImagePython } from "./image-python.js";

const BORN = Date.parse("2026-12-25T16:00:00Z");
const HOUR = 60 * 60_000;

// Two package folders as an image leaves them, and one package a session added after the container started.
const image = async () => {
    const debian = await mkdtemp(join(tmpdir(), "image-python-debian-"));
    const local = await mkdtemp(join(tmpdir(), "image-python-local-"));
    const metadata = async (root: string, name: string, at: number): Promise<void> => {
        await mkdir(join(root, name));
        await utimes(join(root, name), at / 1000, at / 1000);
    };
    await metadata(debian, "pillow-11.1.0.egg-info", BORN - HOUR);
    await metadata(debian, "PyYAML-6.0.2.dist-info", BORN - HOUR);
    await mkdir(join(debian, "Xlib"));
    // Older setuptools leaves a file, with the Python it was built for in its name.
    const xlib = join(debian, "python_xlib-0.33-py3.13.egg-info");
    await writeFile(xlib, "");
    await utimes(xlib, (BORN - HOUR) / 1000, (BORN - HOUR) / 1000);
    await metadata(local, "umu_launcher-1.4.4.dist-info", BORN - HOUR);
    await metadata(local, "numpy-2.3.0.dist-info", BORN + HOUR);
    return { roots: [debian, local, join(local, "missing")], sinceMs: BORN };
};

const recorded = async (command: string): Promise<string[]> =>
    (await withoutImagePython(classifyImageInstalls(command), image)).map((install) => `${install.kind}:${install.tool}`);

test.each<[string, string, string[]]>([
    // Both commands that put Pillow on the card on 2026-12-26 while the image had it.
    ["a guarded install", 'python3 -c "import PIL" || pip install pillow -q; ls', []],
    ["another Python's own pip, guarded", '$PY -c "import PIL" || /tmp/pf/bin/python -m pip install -q pillow', []],
    ["any spelling of the name", "pip install pyyaml python-xlib Umu.Launcher", []],
    ["only what the image lacks stays", "pip install pillow zizmor", ["pip:zizmor"]],
    ["a fallback the image does not have", "uvx zizmor --version || pip install zizmor", ["pip:zizmor"]],
    ["a session's own install is not the image's", "pip install numpy", ["pip:numpy"]],
    ["another version than the image's", "pip install 'pillow>=12'", ["pip:pillow"]],
    ["an upgrade", "pip install -U pillow", ["pip:pillow"]],
    ["an import folder is not a package name", "pip install xlib", ["pip:xlib"]],
    ["another manager's package of the same name", "npm install -g pillow", ["npm:pillow"]],
])("what is recorded of %s", async (_case, command, expected) => {
    expect(await recorded(command)).toEqual(expected);
});

test("nothing is dropped where the container's birth cannot be read", async () => {
    const installs = classifyImageInstalls("pip install pillow");
    expect(await withoutImagePython(installs, async () => undefined)).toEqual(installs);
});
