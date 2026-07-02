import { assertEquals } from "jsr:@std/assert@^1.0.13"
import { OfflineMessageDB } from "./offline.ts"

Deno.test("OfflineMessageDB stores encrypted messages and drains them once", async () => {
  const kv = await Deno.openKv(":memory:")
  try {
    const offline = new OfflineMessageDB(kv)
    await offline.enqueue({
      id: "msg-1",
      from: "alice",
      to: "bob",
      encryptedKey: "wrapped-key",
      iv: "iv",
      ciphertext: "ciphertext",
      createdAt: 1_000,
    })

    const firstDrain = await offline.drain("bob")
    const secondDrain = await offline.drain("bob")

    assertEquals(firstDrain.length, 1)
    assertEquals(firstDrain[0].id, "msg-1")
    assertEquals(firstDrain[0].ciphertext, "ciphertext")
    assertEquals(secondDrain, [])
  } finally {
    kv.close()
  }
})
