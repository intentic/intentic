// The page's frame, one string each, so the outline drawn while the page's code is on its way (OverviewOutline.vue)
// stands on the same lines as the page (SandboxOverview.vue). The head: the logo, then the name and what it runs.
// `sandbox-nameplate` is the hook each look gives the sandbox's face a material by (styles.css, sanctum.css, silver.css).
export const NAMEPLATE = `sandbox-nameplate grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 @2xl:gap-x-6`;
// Under it, the two lists, side by side from 48rem. In Simple only the first is drawn, across the card's width. The rows
// (row/OverviewSettingRow.vue) are one line each, so their rhythm parts them and no rule is drawn between them.
export const LISTS_ONE = `grid border-t border-line-subtle pt-3`;
export const LISTS = `grid gap-x-10 gap-y-4 border-t border-line-subtle pt-3 @3xl:grid-cols-2`;
export const LIST = `flex min-w-0 flex-col`;

// The heading's version chip. Its geometry and its quiet colours are apart, so that reporting an update it can wear a
// tone's wash instead of the quiet one.
export const FACT_CHIP = `inline-flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-2xs leading-4`;
export const FACT_CHIP_QUIET = `border-line-subtle bg-content/5 text-muted`;

// A version as a reader expects to see one: `v` before a bare number, anything else as it is.
export const versionLabel = (version: string): string => (/^\d/.test(version) ? `v${version}` : version);
