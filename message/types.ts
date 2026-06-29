import { SafeUser } from "@/db/user.ts"

export type ChatUser = SafeUser & {
  online: boolean
}

interface MessageBase {
  id?: string // 客户端生成,用于跨 P2P/WS 两条通道去重
  createdAt?: number
  from: string
  to: string
  read?: boolean
  self?: boolean
}

export interface TextMessage extends MessageBase {
  content: string
  type: "text"
}

export interface ImageMessage extends MessageBase {
  url?: string
  type: "image"
}

interface SystemMessage extends MessageBase {
  content: string
  type: "system"
  status: "info" | "success" | "warning" | "error" | "primary" | "neutral"
}

export type Message = TextMessage | ImageMessage | SystemMessage

export interface Contact {
  userId: string
  createdAt: number
  lastMessage: string // 最后一条消息
  lastMessageFrom: string // 最后一条消息来自谁
  lastMessageAt: number // 最后一条消息的时间
  read?: boolean // 已读
}

export interface ContactUser extends Contact {
  avatar: string
  username: string
  online?: boolean
}

// WebRTC 信令:经 Deno KV 邮箱中转,仅在建连握手期使用
// bye:对端(重)上线的通知,收到后丢弃旧连接重新协商(解决刷新后退化)
export type SignalKind = "offer" | "answer" | "ice" | "bye"

// 结构化 ICE candidate(等价 DOM 的 RTCIceCandidateInit),
// 避免在被服务端共享的本文件里引入 DOM lib
export interface IceCandidateInit {
  candidate?: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
  usernameFragment?: string | null
}

export interface SignalMessage {
  id: string // 去重用
  from: string // 发起方 userId(服务端盖章)
  to: string // 目标 userId
  kind: SignalKind
  sdp?: string // offer / answer
  candidate?: IceCandidateInit // ice
  createdAt: number
}

export type EventMapKey =
  | "SESSIONS"
  | "ON_OFF"
  | "ONLINE"
  | "MESSAGE"
  | "SENDED"
  | "PING"
  | "PONG"

type MapTo<T extends string, U extends Record<T, unknown>> = {
  [K in T]: {
    type: K
    data: U[K]
  }
}

export type EventMap = MapTo<
  EventMapKey,
  {
    SESSIONS: { // 聊天列表
      onlines: ChatUser[] // 在线的陌生人
      contacts: ContactUser[] // 联系人
    }
    ON_OFF: boolean // 对方上下线
    ONLINE: {
      history: Message[] // 历史消息
      chatWith?: string // 聊天对象
      online?: boolean // 聊天对象当前是否在线(连接时同步一次,补 ON_OFF 跳变的遗漏)
    }
    PEER: string // peerId
    MESSAGE: Message // 消息
    SENDED: Message // 消息
    PING: { timestamp: number; target: string } // 心跳检测请求
    PONG: { timestamp: number } // 心跳检测响应
  }
>
