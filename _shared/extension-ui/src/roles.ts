// The kit's recipes for an extension that an older editor may still open. `ui` from the package root is the editor's own, so
// a role that editor does not have is no function there and the view throws as it draws. This one is the editor's wherever
// it has every role, and otherwise the recipes as they stood when the extension was built, carried in its bundle: a class
// that editor never had draws nothing, and the view stands. An extension compiled into the editor has no use for it.
import { ui as host } from "@intentic/extension-ui";
import { ui as carried } from "@intentic/ui/recipes";

export const ui: typeof carried = Object.keys(carried).every((role) => role in host) ? host : carried;
