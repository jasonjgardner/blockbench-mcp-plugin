import { join } from "node:path";

const root = join(import.meta.dir, "../../docs");
function serve(port: number): void {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const path = pathname === "/" ? "/index.html" : pathname;
      if (path === "/llms-install.md") return new Response(Bun.file(join(root, "..", path)));
      if (!/^\/(?:sitemap\.xml|[\w-]+\.(?:html|css|js|json)|media\/[\w-]+\.(?:png|webp|mp4|bbmodel|json))$/.test(path)) {
        return new Response("Not found", { status: 404 });
      }
      const file = Bun.file(join(root, path));
      // Let the gallery's download attribute supply the model name.
      if (path.endsWith(".bbmodel")) {
        return new Response(file, { headers: { "Content-Disposition": "attachment" } });
      }
      return new Response(file);
    },
  });
  console.log(`Blockbench MCP docs at ${server.url}`);
}

try {
  serve(Number(process.env.PORT ?? 4173));
} catch (error) {
  if (process.env.PORT || !(error instanceof Error) || !("code" in error) || error.code !== "EADDRINUSE") {
    throw error;
  }
  console.warn("Port 4173 is already in use. Starting a separate preview.");
  serve(0);
}
