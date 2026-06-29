import { Handlers } from "$fresh/server.ts"
import { AppState } from "../../_middleware.ts"
import { SignalDB } from "@/db/signal.ts"

// SSE:服务端 watch 本人信令邮箱(跨 isolate),有新信令即推给客户端。
// EventSource 自带断线重连,信令通道天然抗抖动。
export const handler: Handlers<unknown, AppState> = {
  async GET(_req, ctx) {
    const me = ctx.state.user.id
    const signalService = await SignalDB.create()
    const enc = new TextEncoder()

    let heartbeat: ReturnType<typeof setInterval> | undefined
    let watchReader: ReadableStreamDefaultReader<unknown[]> | undefined

    const body = new ReadableStream({
      async start(controller) {
        const flush = async () => {
          const pending = await signalService.drain(me)
          for (const sig of pending) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(sig)}\n\n`))
          }
        }

        // 先排空历史邮箱(覆盖"对方先发了 offer 我才上线"的情况)
        await flush()

        // SSE keep-alive 注释。新 Deploy 空闲超时最低 5s,故 < 5s 发一次,
        // 既防代理 idle 断开,也避免 serverless 实例被回收。
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(enc.encode(`: ping\n\n`))
          } catch (_e) {
            // 已关闭
          }
        }, 4_000)

        // 持续监听指针变化 → 每次排空邮箱
        watchReader = signalService.watch(me).getReader()
        try {
          while (true) {
            const { done } = await watchReader.read()
            if (done) break
            await flush()
          }
        } catch (_e) {
          // 客户端断开,忽略
        }
      },
      cancel() {
        clearInterval(heartbeat)
        watchReader?.cancel().catch(() => {})
      },
    })

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "connection": "keep-alive",
      },
    })
  },
}
