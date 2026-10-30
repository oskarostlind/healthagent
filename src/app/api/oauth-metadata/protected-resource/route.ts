import { CORS, protectedResourceMetadata } from "@/lib/oauth";

export const runtime = "nodejs";

export function GET(req: Request) {
  return Response.json(protectedResourceMetadata(req), { headers: { ...CORS, "Cache-Control": "public, max-age=300" } });
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
