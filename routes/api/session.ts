import { SocketService } from "@/services/session.ts"
import { Handlers } from "fresh/compat"

export const handler: Handlers = {
  async GET() {
    const sessionService = await SocketService.create()
    return new Response(JSON.stringify(sessionService.displayConnections()))
  },
}
