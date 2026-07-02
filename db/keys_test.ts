import { assertEquals, assertExists } from "jsr:@std/assert@^1.0.13"
import { KeyDB } from "./keys.ts"

Deno.test("KeyDB stores public key with encrypted private key backup", async () => {
  const kv = await Deno.openKv(":memory:")
  try {
    const keys = new KeyDB(kv)
    await keys.setKeyBundle("alice", {
      publicKey: { kty: "RSA", n: "public", e: "AQAB" },
      encryptedPrivateKey: "ciphertext",
      salt: "salt",
      iv: "iv",
      kdf: "PBKDF2-SHA256",
      iterations: 250_000,
    })

    const bundle = await keys.getKeyBundle("alice")

    assertEquals(bundle?.userId, "alice")
    assertEquals(bundle?.publicKey.kty, "RSA")
    assertEquals(bundle?.encryptedPrivateKey, "ciphertext")
    assertEquals(bundle?.iterations, 250_000)
  } finally {
    kv.close()
  }
})

Deno.test("KeyDB public key lookup does not expose encrypted private key backup", async () => {
  const kv = await Deno.openKv(":memory:")
  try {
    const keys = new KeyDB(kv)
    await keys.setKeyBundle("alice", {
      publicKey: { kty: "RSA", n: "public", e: "AQAB" },
      encryptedPrivateKey: "ciphertext",
      salt: "salt",
      iv: "iv",
      kdf: "PBKDF2-SHA256",
      iterations: 250_000,
    })

    const publicKey = await keys.getPublicKey("alice")

    assertExists(publicKey)
    assertEquals(publicKey, {
      userId: "alice",
      publicKey: { kty: "RSA", n: "public", e: "AQAB" },
      updatedAt: publicKey.updatedAt,
    })
    assertEquals("encryptedPrivateKey" in publicKey, false)
  } finally {
    kv.close()
  }
})
