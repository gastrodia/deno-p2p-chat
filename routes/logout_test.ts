import { assertEquals, assertStringIncludes } from "jsr:@std/assert@^1.0.13"
import { createLogoutResponse } from "./logout.ts"

Deno.test("logout response clears auth cookie and redirects to login", () => {
  const response = createLogoutResponse(new Request("http://localhost/logout"))

  assertEquals(response.status, 302)
  assertEquals(response.headers.get("Location"), "/login")
  assertStringIncludes(response.headers.get("Set-Cookie") || "", "auth=;")
  assertStringIncludes(response.headers.get("Set-Cookie") || "", "Max-Age=0")
  assertStringIncludes(response.headers.get("Set-Cookie") || "", "HttpOnly")
})
