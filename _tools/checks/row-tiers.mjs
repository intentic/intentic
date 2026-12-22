// Enforce row.ts tiers through RowGroup/SectionHeader: group-owned density, mark size and row height; RowNote owns padded notes.
// Reject redundant compact density, retired header props, ungrouped rows, nested groups, missing section gaps and per-row heights.
// Ground decides card fill; a group's rows share one height by themselves, so `equal-rows` is retired. Hand-drawn headers belong to kit-substitutes.mjs.
// Shared sectionFindings in extension-ui/check/kit-decisions.mjs also enforces section rules in published extension checks.
// A group never opens on a fixed sentence about itself (leadNoteFindings): that sentence is its header's (i).
import { leadNoteFindings, sectionFindings } from "../../_shared/extension-ui/check/kit-decisions.mjs";
import { blank, classesOf, located, tags, VOID } from "./lib/templates.mjs";
import { perTree } from "./lib/tree.mjs";

// Any Tailwind padding utility, at any breakpoint; `p-0`/`py-0` are a deliberate reset, not geometry.
const PADDING = /(?:^|\s)(?:sm:|md:|lg:|xl:|2xl:|@\w+:|max-\w+:)?(?:p|px|py|pt|pb|pl|pr)-(?!0(?:\s|$))[\w.[\]/-]+/;
// Components that read the tier, plus the app's own `*Row` components wrapping one of them.
const ROW_LIKE = (name) => name === `Row` || name === `DisclosureRow` || name === `SkeletonRows` || name === `RowNote` || /.Row$/.test(name);
const MARKS = new Set([`BrandMark`, `Avatar`, `RoleFace`]);

// Every surface a view is drawn on: the web app, the desktop app, the kit, and every extension in this repository. Every
// rule holds on all of them: an extension's list is the same list, mounted through `@intentic/extension-ui`.
const TEMPLATES = /^_(?:editor\/(?:web|desktop-app|ui)\/src|shared\/extension-ui\/src|extensions)\/.*\.vue$/u;

// Whether a component leans on a group for its size: its template's root is a <Row>/<DisclosureRow> that names no density.
const inheritsTier = (source) => {
    const scan = blank(source);
    const template = scan.indexOf(`<template>`);
    const [first] = template === -1 ? [] : tags(scan, template + `<template>`.length);
    return first !== undefined && (first.name === `Row` || first.name === `DisclosureRow`) && !/(?:^|\s):?density="/u.test(first.attrs);
};
// The same of a component by its name, wherever a file of that name draws it.
const inheritingRows = perTree((tree) => {
    const homes = Map.groupBy(tree.paths().filter((path) => TEMPLATES.test(path)), (path) => path.slice(path.lastIndexOf(`/`) + 1, -`.vue`.length));
    const known = new Map();
    return (component) => {
        if (!known.has(component)) {
            known.set(
                component,
                (homes.get(component) ?? []).some((path) => inheritsTier(tree.read(path) ?? ``)),
            );
        }
        return known.get(component);
    };
});

// What one element says of itself: each answers what is wrong with the tag it is handed, or undefined. `parent` is the
// element that draws around it, `grouped` and `inLead` whether a <RowGroup> or a #lead slot does at any depth, `slot` what a
// `<template>` is ("named", "transparent") and `inherits` whether a component leans on a group for its size.
const ELEMENT_RULES = [
    // ── 1 · a padded line sharing a group's surface with rows drawn from the tier table
    ({ name, attrs, parent, slot }) =>
        parent === `RowGroup` && slot === undefined && !ROW_LIKE(name) && PADDING.test(classesOf(attrs))
            ? `<${name}> is a direct child of a <RowGroup> and sets its own padding, so it sits off the rows it shares a surface with: use <RowNote> (note / empty / action / block), which draws at the group's tier`
            : undefined,
    // ── 2 · a row answering a question its group already answered
    ({ name, attrs, grouped }) =>
        ROW_LIKE(name) && grouped && /(?:^|\s):?density="/u.test(attrs) && !/(?:^|\s)flush(?:[\s=>]|$)/u.test(attrs)
            ? `<${name}> declares its own \`density\` inside a <RowGroup> that already publishes one: move the tier to the group, or keep it here only for a \`flush\` masthead, which outranks the rows under it`
            : undefined,
    // ── 3 · a group asking for the one height its rows already share (row.ts `useRowLines`)
    ({ name, attrs }) =>
        name === `RowGroup` && /(?:^|\s):?equal-rows(?:[\s=>]|$)/u.test(attrs)
            ? `<RowGroup equal-rows> asks for what every group already does: its rows share one height, the described one once any of them is described (row.ts \`useRowLines\`), so drop the prop`
            : undefined,
    // Only `compact` is refused: another tier here is a real, visible exception, and this only stops the default
    // from being written down.
    ({ name, attrs }) =>
        name === `RowGroup` && /(?:^|\s)density="compact"/u.test(attrs)
            ? `<RowGroup density="compact"> restates the default: a group is a list and a list is compact, so drop the prop`
            : undefined,
    // ── 5 · a mark sized by hand where the tier is handing the size out
    ({ name, attrs, inLead }) =>
        MARKS.has(name) && inLead && /(?:^|\s):size="\d+"/u.test(attrs)
            ? `<${name}> in a row's #lead is sized with a literal: take the tier's own — \`<template #lead="{ mark }">\` then \`:size="mark"\` — so a list's marks cannot drift apart again`
            : undefined,
    // ── 6 · a row that expects a group's tier, mounted where there is no group to read it from
    ({ name, attrs, grouped, inherits }) =>
        /^[A-Z]/u.test(name) && !grouped && !/(?:^|\s):?density="/u.test(attrs) && inherits(name)
            ? `<${name}> takes its tier from the <RowGroup> around it and there is none here, so it falls back to \`comfortable\`: put it in a group, or pass \`density\` at this usage`
            : undefined,
];

// `<template v-if>`/`v-for` draw nothing, so a row inside one is still the group's child; `<template #slot>` is
// somebody else's content, owned by its own component.
const slotOf = (name, attrs) => (name !== `template` ? undefined : /(?:^|\s)(?:#|v-slot)/u.test(attrs) ? `named` : `transparent`);

const rowFindings = (source, path, { tree }) => {
    const scan = blank(source);
    const findings = [...sectionFindings(path, scan), ...leadNoteFindings(path, scan)].map(located);
    const inherits = inheritingRows(tree);
    const stack = [];
    for (const { closing, name, attrs, selfClosing, index } of tags(scan)) {
        if (closing !== ``) {
            const open = stack.findLastIndex((frame) => frame.name === name);
            if (open !== -1) {
                stack.length = open;
            }
            continue;
        }
        const slot = slotOf(name, attrs);
        const tag = {
            name,
            attrs,
            slot,
            parent: stack.findLast((frame) => frame.slot !== `transparent`)?.name,
            grouped: stack.some((frame) => frame.name === `RowGroup`),
            inLead: stack.some((frame) => frame.lead),
            inherits,
        };
        findings.push(...ELEMENT_RULES.map((rule) => rule(tag)).filter((why) => why !== undefined).map((why) => ({ index, why })));
        if (selfClosing === `` && !VOID.has(name)) {
            stack.push({ name, slot, lead: slot === `named` && /(?:#lead|v-slot:lead)/u.test(attrs) });
        }
    }
    return findings;
};

export const rules = [
    {
        id: "rows",
        subjects: (path) => TEMPLATES.test(path),
        allow: false,
        crossFile: true,
        find: rowFindings,
        heading: `a list drawn off its tier. A list's size is the list's answer, given once on its <RowGroup>; a header is the kit's, drawn by <SectionHeader>`,
    },
];
