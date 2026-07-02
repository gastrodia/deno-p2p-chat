import { createContext, FunctionComponent } from "preact"
import { useContext, useEffect, useState } from "preact/hooks"
import { IS_BROWSER } from "fresh/runtime"
import { PeerManager } from "@/rtc/PeerManager.ts"
import { publishPublicKey } from "@/utils/e2ee.ts"

interface WsProviderProps {
  from: string
  to?: string
}

interface WsProviderContext extends WsProviderProps {
  peer?: PeerManager
}

const Context = createContext<WsProviderContext | null>(null)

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

    let closed = false
    const heartbeat = () =>
      fetch("/api/presence", { method: "POST" }).catch(() => {})

    publishPublicKey().catch((err) => {
      console.error("publish public key failed:", err)
    })
    heartbeat()
    const heartbeatTimer = setInterval(() => {
      if (document.visibilityState === "visible") heartbeat()
    }, 30_000)
    const onVisibility = () => {
      if (!closed && document.visibilityState === "visible") heartbeat()
    }
    document.addEventListener("visibilitychange", onVisibility)

    // 仅在进入单聊(有 to)时建立 RTCPeerConnection;信令由短轮询完成。
    let peer: PeerManager | undefined
    if (to) {
      peer = new PeerManager(from, to)
    }

    setValue({ from, to, peer })

    return () => {
      closed = true
      clearInterval(heartbeatTimer)
      document.removeEventListener("visibilitychange", onVisibility)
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
