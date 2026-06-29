import { useWsContext } from "@/islands/WsProvider.tsx"
import Header from "@/components/Header.tsx"
import { FunctionComponent } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { ChatUser, EventMap } from "@/message/types.ts"
import ChatItem from "@/components/ChatItem.tsx"
import { Message } from "@/message/types.ts"
import { SafeUser } from "@/db/user.ts"
import ChatForm from "./ChatForm.tsx"
import uuid from "@/utils/uuid.ts"

export interface ChatRoomProps {
  target: ChatUser
  me: SafeUser
}

const ChatRoom: FunctionComponent<ChatRoomProps> = ({ target, me }) => {
  const wsContext = useWsContext()
  const { ws, from, to, peer } = wsContext
  const [chatWith, setChatWith] = useState(target)
  const [chatHistory, setChatHistory] = useState<Message[]>([])
  const [p2pConnected, setP2pConnected] = useState(false)
  const chatContainerRef = useRef<HTMLDivElement>(null)

  const scrollToBottom = () => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight
    }
  }

  // 追加消息,按 id 去重(P2P 与 WS 两条通道可能投递同一条)
  const addMessage = (message: Message) => {
    setChatHistory((history) => {
      if (message.id && history.some((m) => m.id === message.id)) {
        return history
      }
      return [...history, message]
    })
  }

  const handleOnChatWithON_OFF = (data: EventMap["ON_OFF"]) => {
    setChatWith((prev) => ({ ...prev, online: data.data }))
    addMessage({
      type: "system",
      content: data.data
        ? `${chatWith.username} is online`
        : `${chatWith.username} is offline`,
      status: data.data ? "success" : "neutral",
      from: "system",
      to: "system",
    })
  }

  // 发送:P2P 优先(直发+本地回显),并始终走 WS 用于持久化/离线/兜底投递;
  // 同一 id 经 WS 回显(SENDED)或对端经 WS 收到(MESSAGE)时会被去重。
  const sendMessage = (message: Message) => {
    const withId: Message = { ...message, id: uuid() }
    addMessage({ ...withId, self: true }) // 立即本地回显
    peer?.send(withId) // P2P 直发(对端 onMessage 收到)
    ws?.send({ type: "MESSAGE", data: withId }) // 持久化 + 离线兜底
  }

  const handleSendText = (message: string) => {
    sendMessage({ from, to: to!, type: "text", content: message })
  }

  const handleSendImg = (url: string) => {
    sendMessage({ from, to: to!, type: "image", url })
  }

  const handleOnline = (data: EventMap["ONLINE"]) => {
    for (const m of data.data.history) addMessage(m)
    // 连接时同步一次对端在线状态(无系统消息,补 ON_OFF 跳变在重连间隙的遗漏)
    if (typeof data.data.online === "boolean") {
      const online = data.data.online
      setChatWith((prev) => ({ ...prev, online }))
    }
  }

  const handleOnMessage = (data: EventMap["MESSAGE"]) => addMessage(data.data)
  const handleOnSended = (data: EventMap["SENDED"]) => addMessage(data.data)

  useEffect(() => {
    ws?.on("ON_OFF", handleOnChatWithON_OFF)
    ws?.on("ONLINE", handleOnline)
    ws?.on("MESSAGE", handleOnMessage)
    ws?.on("SENDED", handleOnSended)
    return () => {
      ws?.off("ON_OFF", handleOnChatWithON_OFF)
      ws?.off("ONLINE", handleOnline)
      ws?.off("MESSAGE", handleOnMessage)
      ws?.off("SENDED", handleOnSended)
    }
  }, [ws])

  // P2P:订阅直连消息与连接状态
  useEffect(() => {
    if (!peer) return
    const onP2pMessage = (m: Message) => addMessage({ ...m, self: false })
    const onP2pState = (open: boolean) => setP2pConnected(open)
    peer.on("message", onP2pMessage)
    peer.on("state", onP2pState)
    return () => {
      peer.off("message", onP2pMessage)
      peer.off("state", onP2pState)
    }
  }, [peer])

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
