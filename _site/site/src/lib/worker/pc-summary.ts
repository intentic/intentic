import { PcSummarySchema } from "@intentic/api-contract/pc-compat";

// Only the public aggregate crosses origins. Do not copy any part of the visitor's request.
export async function pcSummaryResponse(method: string, get = (url: string, options: RequestInit) => fetch(url, options)): Promise<Response> {
    if (method !== "GET") {
        return new Response(null, { status: 405, headers: { allow: "GET" } });
    }
    try {
        const response = await get("https://api.intentic.dev/compat/pcs/summary", { redirect: "error", signal: AbortSignal.timeout(6000) });
        if (response.ok) {
            const summary = PcSummarySchema.parse(await response.json());
            return Response.json(summary, { headers: { "cache-control": "public, max-age=300" } });
        }
    } catch {
        // An unavailable or malformed summary must never look like an empty list.
    }
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
}
