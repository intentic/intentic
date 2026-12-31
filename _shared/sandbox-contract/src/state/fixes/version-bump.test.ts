import { bumpsVersions } from "./version-bump.js";

test(`a branch that only moves versions is told by its name, and one that merely mentions them is not`, () => {
    const names = [`dependabot/npm_and_yarn/vite-7.1.0`, `renovate/major-eslint`, `engines/bump`, `bump/tools`, `main`, `fix/bump-allocator`, `feat/renovate/x`];
    expect(names.filter(bumpsVersions)).toEqual([`dependabot/npm_and_yarn/vite-7.1.0`, `renovate/major-eslint`, `engines/bump`, `bump/tools`]);
});
