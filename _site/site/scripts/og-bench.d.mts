import type { OgNode } from "@intentic/astro-integrations/og-images";
import type { BenchCard } from "@intentic/site-content/benchmarks";
import type { z } from "zod";

/** The figures a benchmark page hands its card, as og-template.mjs parses them where they arrive. */
export const BENCH_CARD: z.ZodType<BenchCard>;

/** The card a benchmark page is shared with, drawn from its figures over the look's sky; each picture a data URI, when there is one. */
export function benchCard(card: BenchCard, pictures: { mark: string | undefined; sky: string | undefined }): OgNode;
