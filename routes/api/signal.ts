import { AppState } from "../_middleware.ts"
import { SignalDB } from "@/db/signal.ts"
import { SignalKind, SignalMessage } from "@/message/types.ts"
import { Handlers } from "fresh/compat"

const VALID_KINDS: SignalKind[] = ["offer", "answer", "ice", "bye"]

// 客户端投递信令(offer / answer / ice)。无状态 POST,可命中任意 isolate。
export const handler: Handlers<unknown, AppState> = {
  async GET(ctx) {
    const url = new URL(ctx.req.url)
    const peer = url.searchParams.get("peer") || undefined
    const signalService = await SignalDB.create()
    const messages = await signalService.drain(ctx.state.user.id, peer)
    return new Response(JSON.stringify({ messages }), {
      headers: { "content-type": "application/json" },
    })
  },
  async POST(ctx) {
    const req = ctx.req
    const body = await req.json().catch(() => null) as
      | Partial<SignalMessage>
      | null

    if (!body || !body.to || !body.kind || !VALID_KINDS.includes(body.kind)) {
      return new Response("bad signal", { status: 400 })
    }

    const sig: SignalMessage = {
      id: body.id || crypto.randomUUID(),
      from: ctx.state.user.id, // 服务端盖章,防伪造
      to: body.to,
      kind: body.kind,
      sdp: body.sdp,
      candidate: body.candidate,
      createdAt: Date.now(),
    }

    const signalService = await SignalDB.create()
    await signalService.post(sig)
    return new Response(null, { status: 204 })
  },
}
