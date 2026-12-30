import { ui } from "@intentic/ui";

// How an open secret's facts are drawn, one look for every row of them.
export const EDITABLE_VALUE = ui.value();

// The same value where nothing here can change it: the same box, so a column of mixed rows keeps one edge.
export const FIXED_VALUE = `flex min-w-0 flex-col items-start py-1`;

// The value itself, and the quieter line under it that says what it means.
export const VALUE_TEXT = `text-sm text-content`;
export const VALUE_NOTE = `text-xs text-subtle`;
