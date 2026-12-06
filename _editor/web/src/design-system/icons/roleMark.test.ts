import "@intentic/testing/dom";
import { roleMark } from "@intentic/ui";

const kindOf = (label: string, id = label.toLowerCase().replace(/[^a-z0-9]+/g, `-`)): string => roleMark({ id, label }).kind;

test("a project role still named after its repository gets its generated columns, whatever the repository is called", () => {
    expect(roleMark({ id: `project-intentic`, label: `intentic` }).kind).toBe(`columns`);
    expect(roleMark({ id: `project-extensions-intentic-saldeo`, label: `intentic-saldeo` }).kind).toBe(`columns`);
    expect(roleMark({ id: `project-design-system`, label: `design-system` }).kind).toBe(`columns`);
    expect(roleMark({ id: `project-tools-cli-v2`, label: `cli.v2` }).kind).toBe(`columns`);
});

test("a renamed project role, or a card whose own name starts with project, is read by its name", () => {
    expect(roleMark({ id: `project-design-system`, label: `Brand Designer` }).kind).toBe(`design`);
    expect(roleMark({ id: `project-planner`, label: `Project Planner` }).kind).toBe(`planning`);
});

test("each specialty has its own mark", () => {
    expect(kindOf(`Developer`)).toBe(`code`);
    expect(kindOf(`UX Expert`)).toBe(`design`);
    expect(kindOf(`UI/UX`)).toBe(`design`);
    expect(kindOf(`Researcher`)).toBe(`research`);
    expect(kindOf(`Copywriter`)).toBe(`writing`);
    expect(kindOf(`Tutor`)).toBe(`learning`);
    expect(kindOf(`Planner`)).toBe(`planning`);
    expect(kindOf(`Gardener`)).toBe(`growth`);
    expect(kindOf(`Security`)).toBe(`safety`);
});

test("the rightmost specialty wins, since a title ends in what the person does", () => {
    expect(kindOf(`UX Writer`)).toBe(`writing`);
    expect(kindOf(`Frontend Designer`)).toBe(`design`);
    expect(kindOf(`Code Reviewer`)).toBe(`research`);
    expect(kindOf(`Design Engineer`)).toBe(`design`);
});

test("two words read as one only when the joined word says more than the first alone", () => {
    expect(kindOf(`Front-end dev`)).toBe(`code`);
    expect(kindOf(`Book keeper`)).toBe(`learning`);
    expect(kindOf(`On call`)).toBe(`safety`);
    expect(kindOf(`Security Researcher`)).toBe(`research`);
});

test("a generic title decides only when no specialty was named", () => {
    expect(kindOf(`QA Engineer`)).toBe(`safety`);
    expect(kindOf(`Marketing Lead`)).toBe(`growth`);
    expect(kindOf(`Engineer`)).toBe(`code`);
    expect(kindOf(`Product Manager`)).toBe(`planning`);
    expect(kindOf(`Team Lead`)).toBe(`planning`);
});

test("names are read through case, separators and accents, in Polish too", () => {
    expect(kindOf(`uxDesigner`)).toBe(`design`);
    expect(kindOf(`SECURITY_AUDITOR`)).toBe(`safety`);
    expect(kindOf(`Księgowa`, `ksiegowa`)).toBe(`learning`);
    expect(kindOf(`Tłumacz`, `tlumacz`)).toBe(`writing`);
});

test("an unrecognised name gets generated columns, and the label outranks a stale id", () => {
    expect(kindOf(`Ada`)).toBe(`columns`);
    expect(kindOf(`saldeo`)).toBe(`columns`);
    expect(roleMark({ id: `designer` }).kind).toBe(`design`);
    expect(roleMark({ id: `designer`, label: `Ada` }).kind).toBe(`columns`);
});

test("built-in marks depend only on the reserved ID, including in another language", () => {
    expect(roleMark({ id: "full-access", label: "Tous les comptes" }).kind).toBe("all");
    expect(roleMark({ id: "no-accounts", label: "Writer" }).kind).toBe("none");
    expect(roleMark({ id: "custom", label: "All accounts" }).kind).toBe("columns");
});

test("generated geometry is repeatable and nearby repository names differ in silhouette", () => {
    const first = roleMark({ id: "project-intentic", label: "intentic" });
    expect(roleMark({ id: "project-intentic" })).toEqual(first);
    expect(roleMark({ id: "project-extensions-intentic-saldeo", label: "intentic-saldeo" }).cuts).not.toEqual(first.cuts);
    expect(roleMark({ id: "project-intentic", label: "UX Expert" })).toMatchObject({ kind: "design", pigment: first.pigment });
    expect(roleMark({ id: "ada", label: "彩" })).toEqual(roleMark({ id: "ada", label: "Ada" }));
});
