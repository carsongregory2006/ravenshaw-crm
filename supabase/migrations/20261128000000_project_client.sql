-- Link a project to the client it's for. Additive only.
alter table projects add column if not exists client_id uuid references clients(id) on delete set null;
create index if not exists projects_client on projects (client_id);
