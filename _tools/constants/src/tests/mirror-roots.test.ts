// @ts-expect-error -- hand-written .mjs with a .d.mts beside it; see mirror-roots.mjs for why it isn't compiled.
import { replacedMirrorRoots } from "../mirror-roots.mjs";

// Which shell commands replace, rather than empty, a directory other checkouts are mounted over.
test.each<[command: string, replaced: string[]]>([
    // The build that emptied every agent's prisma dist; `generated` and `.cache` are nobody's mirror.
    ["rm -rf ./generated ./dist ./.cache && DATABASE_URL=x prisma generate --no-hints && tsgo", ["./dist"]],
    ["rm -rf services/api/.venv && uv sync", ["services/api/.venv"]],
    ["rm --recursive --force dist", ["dist"]],
    ["rm -r -f dist", ["dist"]],
    ["rm -Rf node_modules/", ["node_modules/"]],
    ["rmdir .venv", [".venv"]],
    ["pnpm exec rimraf dist", ["dist"]],
    ["sudo rm -rf /srv/app/node_modules", ["/srv/app/node_modules"]],
    ['rm -rf "$PKG/dist" "$PKG/.cache"', ['"$PKG/dist"']],
    ["mkdir -p dist; rm -rf dist && rm -rf dist", ["dist"]],
    ["find . \\( -name 'node_modules' -o -name '.cache' -o -name 'dist' \\) -prune -exec rm -rf '{}' +", ["'node_modules'", "'dist'"]],
    ["find . -name dist -delete", ["dist"]],
    // Emptying one is the sanctioned operation.
    ["rm -rf ./dist/*", []],
    ["find ./dist -mindepth 1 -delete", []],
    ["find . -name dist -mindepth 1 -delete", []],
    // Not recursive, not that directory, or not `rm`'s own word.
    ["rm dist", []],
    ["rm -f dist.zip", []],
    ['rm -rf "$out"/sandbox/node_modules/.pnpm/onnxruntime-web@*', []],
    ["docker run -d --rm --name dist image", []],
    ["docker rm -f dist", []],
    ["pnpm rm dist", []],
])("%s replaces %j", (command, replaced) => {
    expect(replacedMirrorRoots(command)).toEqual(replaced);
});
