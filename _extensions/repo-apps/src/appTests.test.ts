import { groupTests } from "./appTests";

it(`groups each _apps folder's projects under its name, at the repository's own root only, and the rest as libraries`, () => {
    const apps = [`mono/_apps/api`, `mono/_apps/web/pkg`, `mono/_apps/web/e2e`];
    const others = [`mono/_libs/engine`, `mono/_libs/kit/_apps/demo`, `mono`];
    const grouped = groupTests([...apps, ...others], `mono`);
    expect(Object.fromEntries(grouped.apps)).toEqual({ api: [apps[0]!], web: apps.slice(1) });
    expect(grouped.libraries).toEqual(others);
});
