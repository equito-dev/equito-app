// The API's own address is api.equito.pro, but the site's addresses answer the API paths too: the site's pages call
// /public/... on their own origin, and SDK 0.1.0/0.1.1 default to equito.pages.dev. Every path listed in
// public/_routes.json reaches this function, which hands the request, unchanged, to the equito-api Worker over a service
// binding. Every other path is a static file and never runs this code.
type Env = { API: { fetch(req: Request): Promise<Response> } }

export const onRequest = (ctx: { request: Request; env: Env }): Promise<Response> => ctx.env.API.fetch(ctx.request)
