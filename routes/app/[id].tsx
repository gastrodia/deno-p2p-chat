import { page, PageProps } from "fresh"
import { UserDB } from "@/db/user.ts"
import ChatRoom, { ChatRoomProps } from "@/islands/ChatRoom.tsx"
import { AppState } from "@/routes/_middleware.ts"
import { Handlers } from "fresh/compat"
import { ChatDB } from "@/db/chats.ts"
import { ContactDB } from "@/db/contact.ts"
import { PresenceDB } from "@/db/presence.ts"

type ChatRoomData = Omit<ChatRoomProps, "me">

const ChatView = (props: PageProps<ChatRoomData, AppState>) => {
  const { data, state } = props
  if (!data || !data.target) return <h1>User not found</h1>
  const { target } = data
  return <ChatRoom target={target} me={state.user} history={data.history} />
}

export default ChatView

export const handler: Handlers<ChatRoomData, AppState> = {
  async GET(ctx) {
    const { id } = ctx.params
    const userService = await UserDB.create()
    const target = await userService.getUserById(id)
    if (!target) return new Response("User not found", { status: 404 })
    const online = await (await PresenceDB.create()).isRecentlyOnline(target.id)
    await (await ContactDB.create()).setContactRead(ctx.state.user.id, id)
    const history = await (await ChatDB.create()).getMessages(
      ctx.state.user.id,
      id,
    )
    return page({
      target: {
        ...target,
        online,
      },
      history,
    })
  },
}
