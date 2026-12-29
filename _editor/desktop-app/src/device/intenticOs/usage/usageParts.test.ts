import { part } from "./figures.testing";
import { familyOf, groupsOf } from "./usageParts";

const NAMES = { "work/aaa": `Harbor`, "work/bbb": `Quay` };

it(`puts every part under a name a person knows, and one nobody told it of under the system`, () => {
    const families = Object.fromEntries(
        [
            `session/browser`,
            `session/app`,
            `session/sound`,
            `session/sway`,
            `session/helpers`,
            `engine`,
            `containerd`,
            `work/builds`,
            `docker`,
            `browser`,
            `programs/intentic-machine`,
            `work/aaa`,
            `work/ccc`,
            `kernel/encryption`,
            `kernel`,
            `clock`,
            `something/new`,
            `unexplained`,
        ].map((name) => [name, familyOf(name, NAMES)]),
    );
    expect(families).toEqual({
        "session/browser": `browser`,
        "session/app": `app`,
        "session/sound": `sound`,
        "session/sway": `screen`,
        "session/helpers": `screen`,
        engine: `docker`,
        containerd: `docker`,
        "work/builds": `docker`,
        docker: `docker`,
        browser: `browser`,
        "programs/intentic-machine": `programs`,
        "work/aaa": `sandbox`,
        "work/ccc": `gone`,
        "kernel/encryption": `system`,
        kernel: `system`,
        clock: `system`,
        "something/new": `system`,
        unexplained: `unexplained`,
    });
});

it(`has a line for each sandbox, and one for all of the containers no sandbox has any more`, () => {
    const groups = groupsOf(
        [`work/aaa`, `work/bbb`, `work/ccc`, `work/ddd`].map((name) => part(name)),
        NAMES,
    );
    expect(groups.map(({ family, name, parts }) => [family, name, parts.length])).toEqual([
        [`sandbox`, `Harbor`, 1],
        [`sandbox`, `Quay`, 1],
        [`gone`, undefined, 2],
    ]);
    expect(new Set(groups.map(({ key }) => key)).size).toBe(3);
});
