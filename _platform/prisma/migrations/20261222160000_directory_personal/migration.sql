-- Whether a listed sandbox is one person's own, copied out of its card as the other columns a search reads are. A card
-- announced before this said nothing of it, and one that says so is announced again within a day.
ALTER TABLE "directory_listing" ADD COLUMN "personal" BOOLEAN NOT NULL DEFAULT false;
