-- Safely let each member choose their own active character without granting
-- permission to edit their campaign role or other membership fields.
create or replace function public.set_active_character(
  p_campaign_id uuid,
  p_character_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.campaign_members
    where campaign_id = p_campaign_id and user_id = auth.uid()
  ) then
    raise exception 'You are not a member of this campaign';
  end if;

  if p_character_id is not null and not exists (
    select 1 from public.characters
    where id = p_character_id
      and campaign_id = p_campaign_id
      and owner_id = auth.uid()
  ) then
    raise exception 'You can only select your own character in this campaign';
  end if;

  update public.campaign_members
  set character_id = p_character_id
  where campaign_id = p_campaign_id and user_id = auth.uid();
end;
$$;

revoke all on function public.set_active_character(uuid, uuid) from public;
grant execute on function public.set_active_character(uuid, uuid) to authenticated;
