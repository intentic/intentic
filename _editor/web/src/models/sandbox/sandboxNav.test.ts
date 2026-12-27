import { sandboxKeyAllowed, sandboxRowLabels, sandboxSectionGroups, sandboxSections } from "./sandboxNav";

// How the Sandbox hub's index is filed. The reach group leads with the three pages that each set one part of who gets in
// and what the box reaches, and closes on the map, the read-only drawing of all of it. What this box does with what
// passes through it and what happened in it are pages few readers open, so they are the last group and two rows, each
// with its pages as tabs: one that sets (the officer's page, what may leave, what the agent may do unasked, how long
// things are kept), and Records, which reads (what the agents did, what people did, what it all used). The one extension
// view a section draws inside itself is kept for that extension, since a stranger's view under the same name would read
// as the sandbox's own record.

it(`gives no extension a built-in section's name as a row of its own`, () => {
    expect(sandboxKeyAllowed(`activity`, false)).toBe(false);
    expect(sandboxKeyAllowed(`audit`, false)).toBe(false);
    expect(sandboxKeyAllowed(`guardrails`, false)).toBe(false);
    expect(sandboxKeyAllowed(`secrets`, false)).toBe(false);
});

// The daemon and the guest's own fence refuse it every page of the hub but Access, an extension's as much as a built-in's.
it(`gives an extension's page a row for a member, and none for a guest`, () => {
    expect(sandboxKeyAllowed(`ports`, false)).toBe(true);
    expect(sandboxKeyAllowed(`ports`, true)).toBe(false);
});

it(`lists the built-in sections a reader can open`, () => {
    expect(sandboxSections(true).map((section) => section.slug)).toContain(`activity`);
    // Below maintainer: Activity is their own turns; every privacy and safety page is refused by the daemon, and Messages'
    // settings (the identity, the blocked contacts) are a maintainer's, the conversations being the rail's Messages page.
    expect(sandboxSections(false).map((section) => section.slug)).toEqual([`overview`, `environment`, `extensions`, `access`, `activity`]);
    expect(sandboxSections(false, true).map((section) => section.slug)).toEqual([`access`]);
});

// A part of the sandbox given to someone below maintainer opens its section for them, and only that one.
it(`opens a section to a reader given the part it runs`, () => {
    const given = (...rights: string[]) => (right: string) => rights.includes(right);
    const slugs = (holds: (right: string) => boolean) => sandboxSections(false, false, new Set(), holds).map((section) => section.slug);
    expect(slugs(given(`secrets`))).toContain(`secrets`);
    expect(slugs(given(`secrets`))).not.toContain(`privacy-shield`);
    expect(slugs(given(`privacy`, `ownAccounts`))).toEqual(expect.arrayContaining([`privacy-shield`, `models`]));
    expect(slugs(given(`privacy`))).not.toContain(`data-protection`);
    // People & access is drawn inside Access, which every member opens already.
    expect(slugs(given(`people`))).toEqual(slugs(given()));
});

it(`leaves out what an organisation hides`, () => {
    const slugs = sandboxSections(true, false, new Set([`guardrails`, `retention`])).map((section) => section.slug);
    expect(slugs).not.toContain(`guardrails`);
    expect(slugs).not.toContain(`retention`);
    expect(slugs).toContain(`privacy-shield`);
});

// Copying from another sandbox is a task and not a setting: found by name and by its links, with no row in the index.
it(`files the copy page under Environment, with no row of its own`, () => {
    const rows = sandboxSectionGroups().flatMap((group) => group.items);
    expect(rows.some((row) => `slug` in row && row.slug === `copy`)).toBe(false);
    expect(sandboxRowLabels().get(`copy`)).toBe(`Environment`);
    expect(sandboxSections(true).map((section) => section.slug)).toContain(`copy`);
    expect(sandboxKeyAllowed(`copy`, false)).toBe(false);
});
