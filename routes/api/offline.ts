import { Handlers } from "fresh/compat"
import { AppState } from "../_middleware.ts"
import { EncryptedOfflineMessage, OfflineMessageDB } from "@/db/offline.ts"
import { ContactDB } from "@/db/contact.ts"

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  })

export const handler: Handlers<unknown, AppState> = {
  async GET(ctx) {
    const url = new URL(ctx.req.url)
    const peer = url.searchParams.get("peer") || undefined
    const offline = await OfflineMessageDB.create()
    const messages = await offline.drain(ctx.state.user.id, peer)
    return json({ messages })
  },
  async POST(ctx) {
    const body = await ctx.req.json().catch(() => null) as
      | Partial<EncryptedOfflineMessage>
      | null
    if (
      !body?.to || !body.encryptedKey || !body.iv || !body.ciphertext
    ) {
      return json({ error: "bad offline message" }, 400)
    }

    const createdAt = Date.now()
    const message: EncryptedOfflineMessage = {
      id: body.id || crypto.randomUUID(),
      from: ctx.state.user.id,
      to: body.to,
      encryptedKey: body.encryptedKey,
      iv: body.iv,
      ciphertext: body.ciphertext,
      createdAt,
    }

    const offline = await OfflineMessageDB.create()
    await offline.enqueue(message)

    const contacts = await ContactDB.create()
    await contacts.addBidirectionalContact(
      message.from,
      message.to,
      "[Encrypted offline message]",
      createdAt,
      false,
    )

    return json({ message }, 201)
  },
}
