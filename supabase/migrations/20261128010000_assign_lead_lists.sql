-- Assign lead lists to a team member (e.g. a setter). Additive only: a new column, a helper,
-- and extra policies that widen access to the leads in lists assigned to you. Existing policies are untouched.

alter table lead_lists add column if not exists assigned_to uuid references profiles(id) on delete set null;
create index if not exists lead_lists_assigned_idx on lead_lists (assigned_to) where assigned_to is not null;

-- True when the contact is in a live lead list assigned to the current user.
create or replace function public.in_my_lead_list(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from lead_list_items i join lead_lists l on l.id = i.list_id
    where i.contact_id = cid and l.assigned_to = auth.uid() and l.archived_at is null
  )
$$;
revoke execute on function public.in_my_lead_list(uuid) from public, anon;
grant execute on function public.in_my_lead_list(uuid) to authenticated;

-- The list itself (read only: renaming/archiving stays with the owner and admins).
create policy "assigned lead lists read" on lead_lists for select to authenticated using (assigned_to = auth.uid());

-- Its leads: read, and update (call status, outcome, notes) while dialing.
create policy "assigned lead list items read" on lead_list_items for select to authenticated
  using (exists (select 1 from lead_lists l where l.id = list_id and l.assigned_to = auth.uid()));
create policy "assigned lead list items update" on lead_list_items for update to authenticated
  using (exists (select 1 from lead_lists l where l.id = list_id and l.assigned_to = auth.uid()))
  with check (exists (select 1 from lead_lists l where l.id = list_id and l.assigned_to = auth.uid()));

-- The people in those lists, and their history, so the lead card works while dialing.
create policy "assigned list contacts read" on contacts for select to authenticated using (in_my_lead_list(id));
create policy "assigned list contacts update" on contacts for update to authenticated using (in_my_lead_list(id));
create policy "assigned list messages" on messages for all to authenticated
  using (in_my_lead_list(contact_id)) with check (in_my_lead_list(contact_id));
create policy "assigned list calls read" on calls for select to authenticated using (in_my_lead_list(contact_id));
create policy "assigned list activities read" on activities for select to authenticated
  using (contact_id is not null and in_my_lead_list(contact_id));
