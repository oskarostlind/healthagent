/**
 * MCP-server (Streamable HTTP, JSON-svar utan SSE). Lägg till i Claude som anpassad connector:
 *   https://<host>/api/mcp/<MCP_TOKEN>
 * Token i sökvägen = enkel personlig åtkomst (ingen OAuth). Håll URL:en hemlig.
 */
import { safeEqual } from "@/lib/auth";
import { TOOLS, callTool } from "@/lib/tools";

export const runtime = "nodejs";
export const maxDuration = 30;

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "healthagent", title: "Hälsodata (Apple Health)", version: "1.0.0" };
const INSTRUCTIONS =
  "Oskars hälsodata från iPhone och Apple Watch (Apple Hälsa), synkad av appen Healthagent. Datum är lokala dagar i Europe/Stockholm. " +
  "Börja gärna med get_sync_status eller get_overview. Använd list_metrics för att se vilka mått som finns, och query_sql för egna analyser.";

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> };

async function handle(msg: Rpc): Promise<Record<string, unknown> | null> {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (!msg.method) return null; // svar från klienten – ignoreras
  if (msg.id === undefined) return null; // notifikation

  switch (msg.method) {
    case "initialize": {
      const requested = String(msg.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: SUPPORTED.includes(requested) ? requested : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: TOOLS.map(({ name, title, description, inputSchema }) => ({
          name,
          title,
          description,
          inputSchema,
          annotations: { readOnlyHint: true, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!TOOLS.some((t) => t.name === name)) return err(-32602, `Okänt verktyg: ${name}`);
      try {
        const data = await callTool(name, args);
        return ok({ content: [{ type: "text", text: JSON.stringify(data) }], isError: false });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return ok({ content: [{ type: "text", text: `Fel: ${message}` }], isError: true });
      }
    }
    case "resources/list":
      return ok({ resources: [] });
    case "resources/templates/list":
      return ok({ resourceTemplates: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    default:
      return err(-32601, `Metoden stöds inte: ${msg.method}`);
  }
}

function authorized(token: string) {
  return safeEqual(token, process.env.MCP_TOKEN);
}

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!authorized(token)) return new Response("Not found", { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  const batch = Array.isArray(body);
  const msgs = (batch ? body : [body]) as Rpc[];
  const out = (await Promise.all(msgs.map(handle))).filter(Boolean);
  if (out.length === 0) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0], { headers: { "Cache-Control": "no-store" } });
}

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!authorized(token)) return new Response("Not found", { status: 404 });
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!authorized(token)) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
