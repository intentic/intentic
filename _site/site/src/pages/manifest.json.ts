import type { APIRoute } from "astro";
import { ORG_HEADLINE, ORG_NAME, ORG_PITCH } from "@intentic/site-content/site";
import { SITE_LOOKS } from "../lib/look/worn";

// The web app manifest is an endpoint so its two colours are the look's canvas, as the page's own theme-color is.
export const GET: APIRoute = () => {
    const canvas = SITE_LOOKS[0]?.themeColour;
    return Response.json({
        name: ORG_NAME,
        short_name: ORG_NAME,
        description: `${ORG_HEADLINE} ${ORG_PITCH}`,
        start_url: "/",
        display: "standalone",
        background_color: canvas,
        theme_color: canvas,
        icons: [
            { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
        ],
    });
};
