import { assertEquals } from "jsr:@std/assert@^1.0.13"
import { PresenceDB } from "./presence.ts"

Deno.test("PresenceDB stores lastSeen and returns online snapshot", async () => {
  const kv = await Deno.openKv(":memory:")
  try {
    const presence = new PresenceDB(kv)
    await presence.heartbeat({
      id: "alice",
      username: "Alice",
      avatar: "/alice.png",
    }, 1_000)
    await presence.heartbeat({
      id: "bob",
      username: "Bob",
      avatar: "/bob.png",
    }, 10_000)

    const snapshot = await presence.snapshot("alice", 70_000, 60_000)

    assertEquals(snapshot.map((user) => user.id), ["bob"])
    assertEquals(snapshot[0].online, true)
  } finally {
    kv.close()
  }
})
