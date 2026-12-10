import { NextResponse } from "next/server";
import { authorized, importLeads, importSchema, unauthorized } from "@/lib/lead-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST { source, list?, leads: [...] } — adds new cold-call leads to a dialer list. Never updates or deletes. */
export async function POST(req: Request) {
  if (!authorized(req)) return unauthorized();
  let raw: unknown;
  try { raw = await req.json(); } catch { return NextResponse.json({ error: "Body must be JSON" }, { status: 400 }); }
  const parsed = importSchema.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: `${i?.path.join(".") || "body"}: ${i?.message ?? "invalid"}` }, { status: 400 });
  }
  try {
    return NextResponse.json(await importLeads(parsed.data));
  } catch (e) {
    console.error("leads import", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Import failed" }, { status: 500 });
  }
}
