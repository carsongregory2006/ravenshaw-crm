"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { safe } from "@/lib/actions/util";
import { createContact, createDeal } from "@/lib/actions/crm";
import { contactLabel, toE164 } from "@/lib/utils";
import { getProfile } from "@/lib/auth";

async function me() {
  const p = await getProfile();
  if (!p) throw new Error("Not signed in");
  return p;
}

export interface PipelineAddInput {
  contact_id?: string | null;
  first_name?: string; last_name?: string; phone?: string; email?: string;
  business?: string; appointment_at?: string | null; notes?: string; stage_id: string;
}

/** Puts a person in the pipeline. Reuses their existing contact (picked, or matched by phone/email) so cold-call leads aren't duplicated. */
export async function addToPipeline(input: PipelineAddInput) {
  return safe(async () => {
    await me();
    const sb = await createClient();
    let contactId = input.contact_id ?? null;
    const phone = input.phone?.trim() ? toE164(input.phone) : null;
    const email = input.email?.trim().toLowerCase() || null;
    if (!contactId && (phone || email)) {
      const { data } = await sb.from("contacts").select("id").or([phone && `phone.eq.${phone}`, email && `email.eq."${email.replace(/"/g, "")}"`].filter(Boolean).join(",")).limit(1);
      contactId = data?.[0]?.id ?? null;
    }
    if (!contactId) {
      const r = await createContact({ first_name: input.first_name, last_name: input.last_name, phone, email, source: "pipeline" });
      if (!r.ok) throw new Error(r.error);
      contactId = r.data.id;
    }
    const { data: c } = await sb.from("contacts").select("first_name, last_name, email, phone").eq("id", contactId).single();
    const person = contactLabel(c) || "New person";
    const name = input.business?.trim() ? `${input.business.trim()} — ${person}` : person;
    const r = await createDeal({
      name, contact_id: contactId, stage_id: input.stage_id, source: "pipeline",
      notes: input.notes?.trim() || null, appointment_at: input.appointment_at || null,
    });
    if (!r.ok) throw new Error(r.error);
    revalidatePath("/pipeline");
    return r.data;
  });
}

export async function updatePipelineCard(id: string, patch: { appointment_at?: string | null; notes?: string | null }) {
  return safe(async () => {
    await me();
    const sb = await createClient();
    const { error } = await sb.from("deals").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
    revalidatePath("/pipeline");
    revalidatePath(`/deals/${id}`);
    return null;
  });
}
