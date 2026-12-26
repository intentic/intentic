import { z } from "zod";

// Words of a list setting, one a line or comma-separated, each once, in order.
export const wordsOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/u).filter((word) => word !== ``))];

// Any value as the JSON a wire carries, checked: a field left undefined is left out.
export const asJson = <T>(value: T): z.core.util.JSONType => z.json().parse(JSON.parse(JSON.stringify(value)));
