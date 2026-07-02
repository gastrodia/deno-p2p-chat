import { useEffect, useState } from "preact/hooks"
import { ChatUser, ContactUser } from "../message/types.ts"
import { FunctionComponent } from "preact"

interface ChatsType {
  onlines: ChatUser[]
  contacts: ContactUser[]
}

const ContactItem: FunctionComponent<{ item: ContactUser }> = ({ item }) => (
  <a
    key={item.userId}
    href={`/app/${item.userId}`}
    className="list-row hover:bg-gray-100"
  >
    <div className={`avatar ${item.online ? "avatar-online" : ""}`}>
      <div className="size-12">
        <img src={item.avatar} alt={item.username} />
      </div>
    </div>
    <div className="overflow-hidden">
      <div>
        {item.username}
        {item.read ? null : (
          <span
            aria-label="success"
            className="ml-2 status status-info animate-bounce"
          >
          </span>
        )}
      </div>
      <div className="list-col-wrap text-xs">
        {item.lastMessage}
      </div>
    </div>
  </a>
)

const OnlineItem: FunctionComponent<{ item: ChatUser }> = ({ item }) => (
  <a
    key={item.id}
    href={`/app/${item.id}`}
    className="list-row hover:bg-gray-100"
  >
    <div className="avatar avatar-online">
      <div className="w-12">
        <img src={item.avatar} alt={item.username} />
      </div>
    </div>
    <div>{item.username}</div>
  </a>
)

const Session = () => {
  const [chats, setChats] = useState<ChatsType>({
    onlines: [],
    contacts: [],
  })

  useEffect(() => {
    let closed = false
    const refresh = async () => {
      if (document.visibilityState !== "visible") return
      await fetch("/api/presence", { method: "POST" }).catch(() => {})
      const res = await fetch("/api/presence")
      if (!res.ok) return
      const data = await res.json() as ChatsType
      if (!closed) setChats(data)
    }
    refresh().catch(() => {})
    const timer = setInterval(() => refresh().catch(() => {}), 30_000)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [])

  return (
    <div className="list bg-base-100 rounded-box shadow-md">
      <div className="p-4 pb-2 text-xs opacity-60 tracking-wide">
        Recent Chats
      </div>
      {chats.contacts.map((item) => (
        <ContactItem key={item.userId} item={item} />
      ))}
      <div className="p-4 pb-2 text-xs opacity-60 tracking-wide">Online</div>
      {chats.onlines.map((item) => <OnlineItem key={item.id} item={item} />)}
    </div>
  )
}

export default Session
