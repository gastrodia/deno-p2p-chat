import randomAvatar from "@/utils/avatar.ts"
import { Handlers } from "fresh/compat"

export const handler: Handlers = {
  async GET() {
    const avatar = await randomAvatar()
    return new Response(avatar)
  },
}
