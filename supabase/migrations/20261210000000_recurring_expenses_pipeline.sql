-- Monthly recurring expenses: each month's copy points back to the first entry of its series.
alter table expenses add column if not exists recurring_source_id uuid references expenses(id) on delete set null;
create unique index if not exists expenses_recurring_month_idx on expenses (recurring_source_id, date);  -- nulls are distinct, so one-off expenses are unaffected

-- Pipeline: when the booked appointment is.
alter table deals add column if not exists appointment_at timestamptz;
