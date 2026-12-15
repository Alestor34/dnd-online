-- 0003_grants.sql
-- Fixes "Failed to load campaigns": tables created by the initial migration
-- lacked explicit table-level GRANTs, so PostgREST roles (anon/authenticated)
-- could not see them depending on the database's default privileges.
-- Row Level Security policies (0001) still gate every row; these GRANTs only
-- restore table-level access for the API roles.

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on all tables in schema public to anon;
grant select, insert, update, delete on all tables in schema public to service_role;

grant usage, select on all sequences in schema public to authenticated, service_role;

-- Default privileges so future tables get the same grants automatically.
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public
  grant select on tables to anon;
