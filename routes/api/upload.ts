import uploadFile from "@/utils/uploadFile.ts"
import { Handlers } from "fresh/compat"

interface UpdateBody {
  file: File
}

export const handler: Handlers<UpdateBody> = {
  async POST(ctx) {
    const req = ctx.req
    const formData = await req.formData()
    const file = formData.get("file") as File
    const url = await uploadFile(file)
    return new Response(url)
  },
}
