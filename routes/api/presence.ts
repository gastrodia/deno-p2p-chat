import { Handlers } from "fresh/compat"
import { AppState } from "../_middleware.ts"
import { ContactDB } from "@/db/contact.ts"
import {
  PRESENCE_ONLINE_WINDOW,
  PresenceDB,
  PresenceSnapshotUser,
} from "@/db/presence.ts"

const json = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
  })

export const handler: Handlers<unknown, AppState> = {
  async GET(ctx) {
    const me = ctx.state.user
    const presence = await PresenceDB.create()
    const contactService = await ContactDB.create()
    const [onlineUsers, contacts] = await Promise.all([
      presence.snapshot(me.id),
      contactService.queryContactUsersByUserId(me.id),
    ])
    const contactIds = new Set(contacts.map((contact) => contact.userId))
    const onlines: PresenceSnapshotUser[] = onlineUsers.filter((user) =>
      !contactIds.has(user.id)
    )
    const contactsWithPresence = await Promise.all(
      contacts.map(async (contact) => ({
        ...contact,
        online: await presence.isRecentlyOnline(
          contact.userId,
          Date.now(),
          PRESENCE_ONLINE_WINDOW,
        ),
      })),
    )

    return json({ onlines, contacts: contactsWithPresence })
  },
  async POST(ctx) {
    const { id, username, avatar } = ctx.state.user
    const presence = await PresenceDB.create()
    await presence.heartbeat({ id, username, avatar })
    return new Response(null, { status: 204 })
  },
}
