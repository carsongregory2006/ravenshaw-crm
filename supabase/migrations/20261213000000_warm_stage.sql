-- Warm stage (between cold calling and booked meetings) + follow-up tracking on deals. Additive only.
update pipeline_stages set position = position + 1
  where position >= (select position from pipeline_stages where key = 'booked')
    and not exists (select 1 from pipeline_stages where key = 'warm');
insert into pipeline_stages (key, name, position, color, probability, is_won, is_lost)
  select 'warm', 'Warm', (select position - 1 from pipeline_stages where key = 'booked'), 'pink', 15, false, false
  where not exists (select 1 from pipeline_stages where key = 'warm');

alter table deals add column if not exists warm_at timestamptz;
alter table deals add column if not exists follow_up_count int not null default 0;
alter table deals add column if not exists last_touch_at timestamptz;
create index if not exists tasks_open_contact_idx on tasks (contact_id, due_at) where completed_at is null;
