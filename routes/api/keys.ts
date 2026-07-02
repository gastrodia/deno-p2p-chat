import { Handlers } from "fresh/compat"
import { AppState } from "../_middleware.ts"
import { KeyBundleInput, KeyDB } from "@/db/keys.ts"

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  })

export const handler: Handlers<unknown, AppState> = {
  async GET(ctx) {
    const url = new URL(ctx.req.url)
    const userId = url.searchParams.get("userId")
    const keys = await KeyDB.create()

    if (!userId) {
      const record = await keys.getKeyBundle(ctx.state.user.id)
      if (!record) return json({ error: "key bundle not found" }, 404)
      return json(record)
    }

    const record = await keys.getPublicKey(userId)
    if (!record) return json({ error: "public key not found" }, 404)

    return json(record)
  },
  async POST(ctx) {
    const body = await ctx.req.json().catch(() => null) as
      | Partial<KeyBundleInput>
      | null
    if (
      !body?.publicKey?.kty || !body.encryptedPrivateKey || !body.salt ||
      !body.iv || body.kdf !== "PBKDF2-SHA256" || !body.iterations
    ) {
      return json({ error: "bad key bundle" }, 400)
    }

    const keys = await KeyDB.create()
    await keys.setKeyBundle(ctx.state.user.id, {
      publicKey: body.publicKey,
      encryptedPrivateKey: body.encryptedPrivateKey,
      salt: body.salt,
      iv: body.iv,
      kdf: body.kdf,
      iterations: body.iterations,
    })
    return new Response(null, { status: 204 })
  },
}
