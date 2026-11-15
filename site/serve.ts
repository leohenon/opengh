import { resolve, sep } from "node:path"
const root = resolve(import.meta.dir, "dist")
const port = Number(process.env.PORT ?? 4321)
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname)
    const filePath = resolve(root, `.${path}`, ...(path.endsWith("/") ? ["index.html"] : []))
    if (!filePath.startsWith(root + sep)) return new Response("Forbidden", { status: 403 })
    const file = Bun.file(filePath)
    if (await file.exists()) return new Response(file)
    if (!path.endsWith("/") && (await Bun.file(resolve(filePath, "index.html")).exists())) {
      return Response.redirect(new URL(`${path}/`, request.url), 301)
    }
    const missing = Bun.file(resolve(root, "404.html"))
    return (await missing.exists()) ? new Response(missing, { status: 404 }) : new Response("Not found", { status: 404 })
  },
})
console.log(`Local website preview: ${server.url}`)

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  server.stop(true)
  process.exit(0)
}
process.on("SIGTERM", () => {
  void shutdown()
})
process.on("SIGINT", () => {
  void shutdown()
})
