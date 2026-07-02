import { useWsContext } from "@/islands/WsProvider.tsx"
import Header from "@/components/Header.tsx"
import { FunctionComponent } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { ChatUser } from "@/message/types.ts"
import ChatItem from "@/components/ChatItem.tsx"
import { Message } from "@/message/types.ts"
import { SafeUser } from "@/db/user.ts"
import ChatForm from "./ChatForm.tsx"
import uuid from "@/utils/uuid.ts"
import { decryptOfflineMessage, encryptOfflineMessage } from "@/utils/e2ee.ts"
import type { EncryptedOfflineMessage } from "@/db/offline.ts"

export interface ChatRoomProps {
  target: ChatUser
  me: SafeUser
  history: Message[]
}

const localHistoryKey = (a: string, b: string) =>
  `deno-p2p-chat:history:${[a, b].sort().join(":")}`

const loadLocalHistory = (from: string, to: string): Message[] => {
  try {
    return JSON.parse(localStorage.getItem(localHistoryKey(from, to)) || "[]")
  } catch (_e) {
    return []
  }
}

const saveLocalMessage = (from: string, to: string, message: Message) => {
  if (message.type === "system") return
  const key = localHistoryKey(from, to)
  const history = loadLocalHistory(from, to)
  if (message.id && history.some((m) => m.id === message.id)) return
  localStorage.setItem(key, JSON.stringify([...history, message]))
}

const ChatRoom: FunctionComponent<ChatRoomProps> = (
  { target, me, history },
) => {
  const wsContext = useWsContext()
  const { from, to, peer } = wsContext
  const [chatWith, setChatWith] = useState(target)
  const [chatHistory, setChatHistory] = useState<Message[]>(history)
  const [p2pConnected, setP2pConnected] = useState(false)
  const chatContainerRef = useRef<HTMLDivElement>(null)

  const scrollToBottom = () => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight
    }
  }

  // 追加消息,按 id 去重(P2P 与 WS 两条通道可能投递同一条)
  const addMessage = (message: Message) => {
    saveLocalMessage(from, to!, message)
    setChatHistory((history) => {
      if (message.id && history.some((m) => m.id === message.id)) {
        return history
      }
      return [...history, message]
    })
  }

  // 发送:P2P 优先。若 DataChannel 不可用,消息在浏览器端加密后进入离线箱。
  const sendMessage = async (message: Message) => {
    const withId: Message = { ...message, id: uuid() }
    addMessage({ ...withId, self: true }) // 立即本地回显
    if (peer?.send(withId)) return

    try {
      const encrypted = await encryptOfflineMessage(to!, withId)
      const response = await fetch("/api/offline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: withId.id, ...encrypted }),
      })
      if (!response.ok) throw new Error("offline queue failed")
      addMessage({
        type: "system",
        content: "Peer is unavailable. Encrypted offline message queued.",
        status: "warning",
        from: "system",
        to: "system",
      })
    } catch (err) {
      console.error("offline send failed:", err)
      const message = err instanceof Error
        ? err.message
        : "Peer is unavailable and offline delivery failed."
      addMessage({
        type: "system",
        content: message,
        status: "error",
        from: "system",
        to: "system",
      })
    }
  }

  const handleSendText = (message: string) => {
    sendMessage({ from, to: to!, type: "text", content: message })
  }

  const handleSendImg = (url: string) => {
    sendMessage({ from, to: to!, type: "image", url })
  }

  useEffect(() => {
    const local = loadLocalHistory(from, to!)
    setChatHistory((current) => {
      const byId = new Map<string, Message>()
      for (const item of [...current, ...local]) {
        byId.set(item.id || `${item.createdAt}-${item.from}`, item)
      }
      return Array.from(byId.values()).sort((a, b) =>
        (a.createdAt || 0) - (b.createdAt || 0)
      )
    })
  }, [from, to])

  // P2P:订阅直连消息与连接状态
  useEffect(() => {
    if (!peer) return
    const onP2pMessage = (m: Message) => addMessage({ ...m, self: false })
    const onP2pState = (open: boolean) => {
      setP2pConnected(open)
      setChatWith((prev) => ({ ...prev, online: open || prev.online }))
    }
    peer.on("message", onP2pMessage)
    peer.on("state", onP2pState)
    return () => {
      peer.off("message", onP2pMessage)
      peer.off("state", onP2pState)
    }
  }, [peer])

  useEffect(() => {
    let closed = false
    const pollOffline = async () => {
      if (document.visibilityState !== "visible") return
      const res = await fetch(`/api/offline?peer=${encodeURIComponent(to!)}`)
      if (!res.ok) return
      const { messages } = await res.json() as {
        messages: EncryptedOfflineMessage[]
      }
      for (const encrypted of messages) {
        try {
          const message = await decryptOfflineMessage(encrypted)
          if (!closed) addMessage({ ...message, self: false })
        } catch (err) {
          console.error("decrypt offline message failed:", err)
        }
      }
    }
    pollOffline().catch(() => {})
    const timer = setInterval(() => pollOffline().catch(() => {}), 5_000)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [to])

  useEffect(() => {
    scrollToBottom()
  }, [chatHistory])

  return (
    <div className="flex flex-col h-dvh w-full overflow-hidden">
      <Header>
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-bold">
            {chatWith.username}
          </h1>
          {chatWith.online
            ? <div className="badge badge-soft badge-success">Online</div>
            : <div className="badge badge-neutral badge-dash">Offline</div>}
          {p2pConnected && (
            <div className="badge badge-soft badge-primary">🔒 P2P</div>
          )}
        </div>
      </Header>

      <div ref={chatContainerRef} className="flex-1 p-4 overflow-y-auto">
        {chatHistory.map((message, index) => {
          return (
            <ChatItem key={index} message={message} me={me} target={chatWith} />
          )
        })}
      </div>
      <div className="border-t p-4">
        <ChatForm
          handleSendText={handleSendText}
          handleSendImg={handleSendImg}
        />
      </div>
    </div>
  )
}

export default ChatRoom
