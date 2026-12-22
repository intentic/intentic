import { groupTests } from "./appTests";

describe(`groupTests`, () => {
    const projects = [
        `mono/_apps/api`, // an app with its tests at its root
        `mono/_apps/web/pkg`, // nested under the app "web"
        `mono/_apps/web/e2e`, // a second project of the same app
        `mono/_apps/cli`, // an _apps folder the daemon cannot start: its tests are listed all the same
        `mono/_libs/engine`, // a lib → libraries
        `mono`, // repo root → libraries
    ];

    it(`lists each _apps folder's projects under its name, and everything else as libraries`, () => {
        const { apps, libraries } = groupTests(projects, `mono`);
        expect([...apps.entries()]).toEqual([
            [`api`, [`mono/_apps/api`]],
            [`web`, [`mono/_apps/web/pkg`, `mono/_apps/web/e2e`]],
            [`cli`, [`mono/_apps/cli`]],
        ]);
        expect(libraries).toEqual([`mono/_libs/engine`, `mono`]);
    });

    it(`reads _apps only at the repository's own root`, () => {
        const { apps, libraries } = groupTests([`mono/_libs/kit/_apps/demo`], `mono`);
        expect(apps.size).toBe(0);
        expect(libraries).toEqual([`mono/_libs/kit/_apps/demo`]);
    });

    it(`returns empty groups when there are no projects`, () => {
        const { apps, libraries } = groupTests([], `mono`);
        expect(apps.size).toBe(0);
        expect(libraries).toEqual([]);
    });
});
