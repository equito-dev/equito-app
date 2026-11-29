// Equito's public addresses, shared by the API (agent card, discovery) and the site (links, code samples, the static
// facts in index.html). The site is the Pages project "equito" on equito.pro; the API is the equito-api Worker on its
// custom domain api.equito.pro. The old Pages address (equito.pages.dev) and equito.pro itself still answer the API
// paths through site/functions, so SDK 0.1.0 and 0.1.1 (which default to equito.pages.dev) keep working.
// DEFAULT_BASE_URL in sdk/src/index.ts must equal API_URL (a test checks); changing it means a new SDK version.
export const SITE_URL = "https://equito.pro";
export const API_URL = "https://api.equito.pro";
