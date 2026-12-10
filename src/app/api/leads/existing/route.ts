import { NextResponse } from "next/server";
import { authorized, existingLeads, unauthorized } from "@/lib/lead-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET → { count, leads: [{ company, phone, domain }] } for every lead already in the CRM. */
export async function GET(req: Request) {
  if (!authorized(req)) return unauthorized();
  try {
    const leads = await existingLeads();
    return NextResponse.json({ count: leads.length, leads });
  } catch (e) {
    console.error("leads existing", e);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }
}
