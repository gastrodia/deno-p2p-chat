import { createContext, FunctionComponent } from "preact"
import { useContext, useEffect, useState } from "preact/hooks"
import { IS_BROWSER } from "fresh/runtime"
import { createWs, WsMessage } from "@/message/index.ts"
import { PeerManager } from "@/rtc/PeerManager.ts"
import { SignalMessage } from "@/message/types.ts"

interface WsProviderProps {
  from: string
  to?: string
  ws?: WsMessage
}

interface WsProviderContext extends WsProviderProps {
  peer?: PeerManager
}

const Context = createContext<WsProviderContext | null>(null)

// WebSocket 需要带 scheme 的绝对地址，Safari 等浏览器不接受相对路径
const buildWsUrl = (to?: string) => {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:"
  return `${protocol}//${location.host}/api/ws?target=${to || ""}`
}

export const useWsContext = () => {
  const value = useContext(Context)
  if (!value) {
    throw new Error(
      "useWsContext must be used within a WsProvider",
    )
  }
  return value
}

const WsProvider: FunctionComponent<WsProviderProps> = (
  { children, from, to },
) => {
  // ws / peer 在浏览器副作用里创建,SSR 阶段为 undefined(消费方均用可选链保护)
  const [value, setValue] = useState<WsProviderContext>({ from, to })

  useEffect(() => {
    if (!IS_BROWSER) return

    // 1. WebSocket:在线状态 / 会话列表 / 离线消息兜底(自带自动重连)
    const ws = createWs(buildWsUrl(to), (w) => {
      w.send({
        type: "PING",
        data: { target: from, timestamp: Date.now() },
      })
    })

    // 2. 仅在进入单聊(有 to)时建立 P2P 信令通道 + RTCPeerConnection
    let peer: PeerManager | undefined
    let es: EventSource | undefined
    if (to) {
      peer = new PeerManager(from, to)
      // SSE 监听本人信令邮箱;EventSource 自带断线重连
      es = new EventSource("/api/signal/watch")
      es.onmessage = (e) => {
        try {
          const sig = JSON.parse(e.data) as SignalMessage
          // 只处理来自当前聊天对象的信令
          if (sig.from === to) peer!.onSignal(sig)
        } catch (err) {
          console.error("bad signal:", err)
        }
      }
    }

    setValue({ from, to, ws, peer })

    return () => {
      ws.close()
      es?.close()
      peer?.close()
    }
  }, [from, to])

  return (
    <Context.Provider value={value}>
      {children}
    </Context.Provider>
  )
}

export default WsProvider
