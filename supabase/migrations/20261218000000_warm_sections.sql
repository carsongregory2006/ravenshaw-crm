-- Two more Warm sections you move people into by hand. Additive only.
update pipeline_stages set position = position + 2 where position >= 3 and key not in ('warm_later', 'warm_old')
  and not exists (select 1 from pipeline_stages where key = 'warm_later');
insert into pipeline_stages (key, name, position, color, probability, is_won, is_lost)
select 'warm_later', 'Follow up later', 3, 'yellow', 15, false, false
where not exists (select 1 from pipeline_stages where key = 'warm_later');
insert into pipeline_stages (key, name, position, color, probability, is_won, is_lost)
select 'warm_old', 'Warm but old', 4, 'gray', 10, false, false
where not exists (select 1 from pipeline_stages where key = 'warm_old');
