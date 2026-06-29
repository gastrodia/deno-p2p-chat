// 维护在线用户的 WebSocket。
// 关键:新版 Deno Deploy 多 isolate,本类的 connections 只持有「连到本 isolate」的 socket;
// 全局在线态 / 在线列表统一放 PresenceDB(KV)。跨 isolate 的事件投递经 KV 邮箱 + watch。

import { SafeUser } from "@/db/user.ts"
import {
  ChatUser,
  ContactUser,
  EventMap,
  EventMapKey,
  Message,
} from "../message/types.ts"
import { ContactDB } from "@/db/contact.ts"
import { ChatDB } from "@/db/chats.ts"
import { PresenceDB } from "@/db/presence.ts"

interface LocalConn {
  socket: WebSocket
  user: SafeUser
  chatWith?: string
  // 变更检测:避免周期重算时重复下发相同的 SESSIONS / ON_OFF
  lastSessions?: string
  lastChatWithOnline?: boolean
}

export class SocketService {
  // 仅保存连到「本 isolate」的 socket;全局在线态在 PresenceDB
  public connections = new Map<string, LocalConn>()

  private static instance: SocketService | null = null

  // 本 isolate 唯一的 presence 指针监听 + 兜底周期重算
  private presenceReader?: ReadableStreamDefaultReader<unknown[]>
  private sweepTimer?: ReturnType<typeof setInterval>
  // 每个本地用户一个投递邮箱监听
  private deliveryReaders = new Map<
    string,
    ReadableStreamDefaultReader<unknown[]>
  >()
  // recompute 串行化,合并并发触发
  private recomputing = false
  private recomputeQueued = false

  displayConnections() {
    // 调试端点:仅反映本 isolate 的本地连接(socket 不可序列化,略去)
    return Array.from(this.connections.entries()).map(([key, value]) => ({
      key,
      user: value.user,
      chatWith: value.chatWith,
    }))
  }

  async isOnline(userId?: string): Promise<boolean> {
    if (!userId) return false
    const presence = await PresenceDB.create()
    return (await presence.get(userId)) !== null
  }

  async addConnection(user: SafeUser, socket: WebSocket, chatWith?: string) {
    // 先登记本地连接,避免紧随其后的入站消息找不到 conn
    this.connections.set(user.id, { socket, user, chatWith })

    const contactService = await ContactDB.create()
    if (chatWith) {
      // 把未读消息设为已读
      await contactService.setContactRead(user.id, chatWith)
    }

    const presence = await PresenceDB.create()
    await presence.setOnline({ user, chatWith, updatedAt: Date.now() })

    this.ensurePresenceWatch()
    await this.startDelivery(user.id)

    // 始终向(重)连入的本人回送 ONLINE:除历史消息外,带上对端「当前」在线状态。
    // ON_OFF 只在对端上下线瞬间推送,(重)连后的一方会错过该跳变而卡在过时状态,
    // 故连接建立时主动同步一次当前态(WS 会因 Deploy 空闲超时/实例回收频繁重连)。
    if (chatWith) {
      const contacts = await contactService.queryContactUsersByUserId(user.id)
      const isContact = contacts.some((v) => v.userId === chatWith)
      const history = isContact
        ? await (await ChatDB.create()).getMessages(user.id, chatWith)
        : []
      const online = (await presence.get(chatWith)) !== null
      const conn = this.connections.get(user.id)
      if (conn) conn.lastChatWithOnline = online // 避免随后 recompute 重复发 ON_OFF
      this.sendLocal(user.id, "ONLINE", { history, chatWith, online })
    } else {
      this.sendLocal(user.id, "ONLINE", { history: [] })
    }

    // 立即给本地用户(含本人)算一份列表;其它 isolate 经 presence_ptr 重算
    await this.recomputeLocal()
  }

  // 某一方断开:清本地连接并下线。带 socket 守卫,忽略旧连接迟到的 close(重连竞态)
  async removeConnection(userId: string, socket?: WebSocket) {
    const conn = this.connections.get(userId)
    if (!conn) return
    if (socket && conn.socket !== socket) return

    this.stopDelivery(userId)
    this.connections.delete(userId)

    const presence = await PresenceDB.create()
    await presence.setOffline(userId) // bump → 各 isolate 重算,对端看到下线

    await this.recomputeLocal()
    if (this.connections.size === 0) this.teardownPresenceWatch()
  }

  // 任意入站消息都为该用户续期在线态(只刷 TTL,不 bump 指针)
  async heartbeat(userId: string) {
    const conn = this.connections.get(userId)
    if (!conn) return
    const presence = await PresenceDB.create()
    await presence.refresh({
      user: conn.user,
      chatWith: conn.chatWith,
      updatedAt: Date.now(),
    })
  }

  // ── 推送 ──

  // 直发本地 socket(确定在本 isolate 时用)。返回 false 表示该用户不在本 isolate。
  private sendLocal<K extends EventMapKey>(
    userId: string,
    type: K,
    data: EventMap[K]["data"],
  ): boolean {
    const conn = this.connections.get(userId)
    if (!conn) return false
    try {
      conn.socket.send(JSON.stringify({ type, data }))
      return true
    } catch (_e) {
      return false
    }
  }

  // 通用推送:在本 isolate 则直发,否则投递到对方邮箱,由其所在 isolate 的 watch 转发
  async sendToUser<K extends EventMapKey>(
    userId: string,
    type: K,
    data: EventMap[K]["data"],
  ) {
    if (this.sendLocal(userId, type, data)) return
    const presence = await PresenceDB.create()
    await presence.postDelivery(userId, { type, data })
  }

  // ── 列表重算(只针对本 isolate 的本地用户)──

  private async recomputeLocal() {
    if (this.recomputing) {
      this.recomputeQueued = true
      return
    }
    this.recomputing = true
    try {
      await this.doRecompute()
    } catch (e) {
      console.error("recomputeLocal error:", e)
    } finally {
      this.recomputing = false
      if (this.recomputeQueued) {
        this.recomputeQueued = false
        this.recomputeLocal()
      }
    }
  }

  private async doRecompute() {
    if (this.connections.size === 0) return
    const presence = await PresenceDB.create()
    const records = await presence.list()
    const onlineIds = new Set(records.map((r) => r.user.id))
    const onlineUsers: ChatUser[] = records.map((r) => ({
      ...r.user,
      online: true,
    }))
    const contactService = await ContactDB.create()

    for (const [userId, conn] of this.connections.entries()) {
      // 联系人每次从 DB 取,保证「最后一条消息 / 未读」是最新的
      const raw = await contactService.queryContactUsersByUserId(userId)
      const contacts: ContactUser[] = raw.map((c) => ({
        ...c,
        online: onlineIds.has(c.userId),
      }))
      // 陌生人 = 在线但不在联系人里、且不是自己
      const onlines = onlineUsers.filter(
        (u) => u.id !== userId && !contacts.some((c) => c.userId === u.id),
      )
      const sessions = { onlines, contacts }
      const key = JSON.stringify(sessions)
      if (conn.lastSessions !== key) {
        conn.lastSessions = key
        this.sendLocal(userId, "SESSIONS", sessions)
      }

      // 当前聊天对象的上下线
      if (conn.chatWith) {
        const online = onlineIds.has(conn.chatWith)
        if (conn.lastChatWithOnline !== online) {
          conn.lastChatWithOnline = online
          this.sendLocal(userId, "ON_OFF", online)
        }
      }
    }
  }

  // ── presence 指针监听(单实例级)+ 兜底周期重算 ──

  private ensurePresenceWatch() {
    if (this.presenceReader) return
    ;(async () => {
      const presence = await PresenceDB.create()
      const reader = presence.watchPresence().getReader()
      this.presenceReader = reader
      try {
        while (true) {
          const { done } = await reader.read()
          if (done) break
          await this.recomputeLocal()
        }
      } catch (_e) {
        // 已取消
      }
    })()
    // 兜底:周期重算,捕捉异常断连导致的 presence TTL 静默过期(无 ptr bump)
    this.sweepTimer = setInterval(() => {
      this.recomputeLocal().catch(() => {})
    }, 8_000)
  }

  private teardownPresenceWatch() {
    this.presenceReader?.cancel().catch(() => {})
    this.presenceReader = undefined
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = undefined
  }

  // ── 投递邮箱监听(每个本地用户一个)──

  private async startDelivery(userId: string) {
    const presence = await PresenceDB.create()
    await this.flushDelivery(userId, presence) // 先排空上线前的积压
    const reader = presence.watchDelivery(userId).getReader()
    this.deliveryReaders.set(userId, reader)
    ;(async () => {
      try {
        while (true) {
          const { done } = await reader.read()
          if (done) break
          if (!this.connections.has(userId)) break
          await this.flushDelivery(userId, presence)
        }
      } catch (_e) {
        // 已取消
      }
    })()
  }

  private async flushDelivery(userId: string, presence: PresenceDB) {
    const conn = this.connections.get(userId)
    if (!conn) return
    const envs = await presence.drainDelivery(userId)
    for (const env of envs) {
      try {
        conn.socket.send(JSON.stringify({ type: env.type, data: env.data }))
      } catch (_e) {
        // socket 已关闭
      }
    }
  }

  private stopDelivery(userId: string) {
    const r = this.deliveryReaders.get(userId)
    if (r) {
      r.cancel().catch(() => {})
      this.deliveryReaders.delete(userId)
    }
  }

  // ── 事件处理 ──

  async eventHandle<K extends keyof EventMap>(type: K, data: EventMap[K]) {
    await this.eventHandleMap[type]?.(data)
  }

  eventHandleMap: {
    [K in keyof EventMap]?: (data: EventMap[K]) => void
  } = {
    MESSAGE: async ({ data }) => await this.messageHandle(data),
    PING: ({ data }) => {
      // target 即发起方本人,固定在本 isolate
      this.sendLocal(data.target, "PONG", data)
    },
  }

  async messageHandle(message: Message) {
    const { type } = message
    switch (type) {
      case "text":
        await this.onTextMessage(message)
        break
      case "image":
        await this.onImageMessage(message)
        break
    }
  }

  // 判断对方此刻是否正在看与本人的对话(决定是否实时推 MESSAGE);对方可能在别的 isolate
  async handleMessageBefore<T extends Message>(message: T): Promise<T> {
    const { from, to } = message
    const presence = await PresenceDB.create()
    const toRec = await presence.get(to)
    return {
      ...message,
      read: toRec?.chatWith === from,
      createdAt: Date.now(),
    }
  }

  async onTextMessage(payload: Message) {
    const message = await this.handleMessageBefore(payload)
    if (message.read) {
      await this.sendToUser(message.to, "MESSAGE", { ...message, self: false })
    }
    await this.saveMessage(message)
  }

  async onImageMessage(payload: Message) {
    const message = await this.handleMessageBefore(payload)
    if (message.read) {
      await this.sendToUser(message.to, "MESSAGE", { ...message, self: false })
    }
    await this.saveMessage(message)
  }

  async saveMessage(message: Message) {
    const chatService = await ChatDB.create()
    await chatService.saveMessage(message)
    // 保存联系人
    const contactService = await ContactDB.create()
    const { from, to, type, createdAt, read } = message
    let lastMessage = ""
    if (type === "text") {
      lastMessage = message.content || ""
    } else if (type === "image") {
      lastMessage = "[IMAGE]"
    }
    await contactService.addBidirectionalContact(
      from,
      to,
      lastMessage,
      createdAt!,
      read,
    )

    // 联系人列表(最后一条 / 未读)变了 → bump 指针,from 与 to 所在 isolate 重算 SESSIONS
    const presence = await PresenceDB.create()
    await presence.bump()

    // 给发送方回执(发送方即本连接,固定在本 isolate)
    await this.sendToUser(from, "SENDED", { ...message, self: true })
  }

  static create() {
    if (!this.instance) {
      this.instance = new SocketService()
    }
    return this.instance
  }
}
