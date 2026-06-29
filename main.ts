/// <reference lib="deno.unstable" />

import "@std/dotenv/load"

import { App, staticFiles } from "fresh"
import { type AppState } from "./routes/_middleware.ts"

export const app = new App<AppState>()

app.use(staticFiles())

// File-system based routes (routes/ + islands/), collected by the Builder
// (see dev.ts) and served in production via _fresh/server.js.
app.fsRoutes()
