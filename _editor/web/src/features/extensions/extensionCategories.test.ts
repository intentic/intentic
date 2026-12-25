import { sectionsBy } from "./extensionCategories";

it(`lists what declares nothing, or a section this build has never heard of, under Other rather than dropping it`, () => {
    const items = [{ id: `mystery` }, { id: `incidents`, category: `observability` }, { id: `notes`, category: `knowledge` }];
    const sections = sectionsBy<{ id: string; category?: string }>(items, (item) => item.category);
    expect(sections.map((section) => [section.id, section.entries.map((item) => item.id)])).toEqual([
        [`knowledge`, [`notes`]],
        [`other`, [`mystery`, `incidents`]],
    ]);
});
