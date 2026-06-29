import { AppState } from "../_middleware.ts"
import { SocketService } from "@/services/session.ts"
import { Handlers } from "fresh/compat"

interface WsRequest {
  target?: string
}

export const handler: Handlers<WsRequest, AppState> = {
  GET(ctx) {
    const req = ctx.req
    const url = new URL(req.url)
    const chatWith = url.searchParams.get("target") || void 0
    const { username, id, avatar } = ctx.state.user
    const fromUser = { username, id, avatar }

    const { socket, response } = Deno.upgradeWebSocket(req)

    const sessionService = SocketService.create()

    socket.onopen = () => {
      sessionService.addConnection(fromUser, socket, chatWith)
    }
    socket.onclose = () => {
      // 带上 socket:多实例频繁重连下,忽略旧连接迟到的 close,避免误删新连接
      sessionService.removeConnection(fromUser.id, socket)
    }

    socket.onmessage = async (event: MessageEvent) => {
      const payload = JSON.parse(event.data)
      const type = payload.type
      // 任意入站消息都为本人续期在线态(presence TTL)
      await sessionService.heartbeat(fromUser.id)
      await sessionService.eventHandle(type, payload)
    }
    return response
  },
}
