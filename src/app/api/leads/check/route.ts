import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authorized, findExisting, normDomain, normPhone, unauthorized } from "@/lib/lead-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?phone=…&website=… → { exists } if either is already in the CRM. */
export async function GET(req: Request) {
  if (!authorized(req)) return unauthorized();
  const url = new URL(req.url);
  const phoneRaw = url.searchParams.get("phone"), websiteRaw = url.searchParams.get("website");
  if (!phoneRaw && !websiteRaw) return NextResponse.json({ error: "Pass phone and/or website" }, { status: 400 });
  const phone = normPhone(phoneRaw), domain = normDomain(websiteRaw);
  if (!phone && !domain) return NextResponse.json({ error: "phone/website not recognized" }, { status: 400 });
  try {
    const hit = await findExisting(createAdminClient(), phone ? [phone] : [], domain ? [domain] : []);
    return NextResponse.json({ exists: hit.phones.size > 0 || hit.domains.size > 0 });
  } catch (e) {
    console.error("leads check", e);
    return NextResponse.json({ error: "Check failed" }, { status: 500 });
  }
}
