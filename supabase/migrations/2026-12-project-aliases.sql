-- Project aliases (Dec 2026): other names a project can be found by, comma-separated.
alter table projects add column if not exists aliases text;
update projects set aliases = 'Aquinos' where name = 'AQS' and aliases is null;
update projects set aliases = 'Amorim Cork Solutions' where name = 'ACS' and aliases is null;
update projects set aliases = 'Mota Pastas' where name = 'MCS' and aliases is null;
