/**
 * MCP (Streamable HTTP, JSON-svar utan SSE). Anropas med OAuth-access-token från Claude eller ChatGPT.
 */
import { TOOLS, callTool } from "./tools";
import { SCOPE } from "./oauth";

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "healthagent", title: "Healthagent – Apple Hälsa", version: "2.4.0" };
const INSTRUCTIONS =
  "Användarens hälsodata från iPhone och Apple Watch (Apple Hälsa), synkad av appen Healthagent. Svara på samma språk som användaren. Datum är lokala dagar i Europe/Stockholm. " +
  "Börja gärna med get_sync_status eller get_overview. Använd list_metrics för att se vilka mått som finns. " +
  "För ett enskilt pass: list_workouts → workout_id → get_workout_detail (km-tider med GAP, zoner, pulsdrift, best efforts, TRIMP, dagsform) och get_workout_streams (tidsserie). get_training_load ger fitness/fatigue/form över tid, get_best_efforts topplistor, find_similar_workouts samma runda över tid, och egna segment skapas med create_segment och följs med get_segment_efforts. Healthagent ger inte medicinska råd.";

export type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export async function handleRpc(msg: Rpc, userId: string): Promise<Record<string, unknown> | null> {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (!msg.method) return null;
  if (msg.id === undefined) return null;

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
        tools: TOOLS.map(({ name, title, description, inputSchema, write }) => ({
          name,
          title,
          description,
          inputSchema,
          annotations: { title, readOnlyHint: !write, destructiveHint: write === "delete", idempotentHint: !write || write === "delete", openWorldHint: false },
          // ChatGPT (Apps SDK): verktyget kräver OAuth-inloggning.
          securitySchemes: [{ type: "oauth2", scopes: [SCOPE] }],
          _meta: { securitySchemes: [{ type: "oauth2", scopes: [SCOPE] }] },
        })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!TOOLS.some((t) => t.name === name)) return err(-32602, `Okänt verktyg: ${name}`);
      try {
        const data = await callTool(name, args, userId);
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
