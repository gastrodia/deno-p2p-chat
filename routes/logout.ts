import { Handlers } from "fresh/compat"

export function createLogoutResponse(req: Request) {
  const url = new URL(req.url)
  const isHttps = url.protocol === "https:" ||
    req.headers.get("x-forwarded-proto") === "https"
  const secure = isHttps ? " Secure;" : ""

  return new Response("", {
    status: 302,
    headers: {
      Location: "/login",
      "Set-Cookie": `auth=; Path=/; HttpOnly; Max-Age=0;${secure} SameSite=Lax`,
    },
  })
}

export const handler: Handlers = {
  POST(ctx) {
    return createLogoutResponse(ctx.req)
  },
}
