import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { type AppRecipe, AppRecipeSchema } from "@intentic/sandbox-contract/schemas/app-recipe";

/* APP RECIPES READ FROM A FOLDER (2026-12-28): one JSON file for each app (schemas/app-recipe.ts says what is in one), its
   pictures beside it. */

const IMAGE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };

const namesIn = (folder: string): readonly string[] => {
    try {
        // allow(daemon-sync-io): read once, as the daemon is put together and before it listens.
        return readdirSync(folder);
    } catch (error) {
        // Only a development sandbox can lack it, whose image is older than the code mounted over it: it offers no apps until
        // it is rebuilt, which its Environment page asks for.
        undefinedIfMissing(error);
        return [];
    }
};

/** Every recipe in `folder`, by name. One that does not read fails them all, by the name of its file. */
export const readRecipes = (folder: string): readonly AppRecipe[] =>
    namesIn(folder)
        .filter((name) => name.endsWith(".json"))
        .toSorted()
        .map((name) => {
            try {
                // allow(daemon-sync-io): as above.
                return AppRecipeSchema.parse(JSON.parse(readFileSync(join(folder, name), "utf8")));
            } catch (error) {
                throw new Error(`the app recipe ${name} does not read: ${errorMessage(error)}`, { cause: error });
            }
        });

/** A picture a recipe in `folder` names, as the data: URL a listing carries. */
export const recipePicture = (folder: string, picture: string): string =>
    // allow(daemon-sync-io): as above.
    `data:${IMAGE_TYPES[extname(picture)] ?? "image/png"};base64,${readFileSync(join(folder, picture), "base64")}`;
