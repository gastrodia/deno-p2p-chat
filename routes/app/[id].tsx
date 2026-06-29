import { page, PageProps } from "fresh"
import { UserDB } from "@/db/user.ts"
import ChatRoom, { ChatRoomProps } from "@/islands/ChatRoom.tsx"
import { SocketService } from "@/services/session.ts"
import { AppState } from "@/routes/_middleware.ts"
import { Handlers } from "fresh/compat"

const ChatView = (props: PageProps<ChatRoomProps, AppState>) => {
  const { data, state } = props
  if (!data || !data.target) return <h1>User not found</h1>
  const { target } = data
  return <ChatRoom target={target} me={state.user} />
}

export default ChatView

export const handler: Handlers = {
  async GET(ctx) {
    const { id } = ctx.params
    const userService = await UserDB.create()
    const target = await userService.getUserById(id)
    if (!target) return page()
    const sessionService = SocketService.create()
    const online = await sessionService.isOnline(target?.id)
    return page({
      target: {
        ...target,
        online,
      },
    })
  },
}
