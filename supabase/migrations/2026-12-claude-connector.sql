alter table tasks add column if not exists created_by text;
alter table ideas add column if not exists created_by text;
alter table projects add column if not exists workspace_folder text;
