-- Harden role boundaries and provide a narrow GM-only character privacy action.
-- Existing permissive self-membership and invitation policies allowed privilege escalation.

drop policy if exists "members insert self" on public.campaign_members;
drop policy if exists "members gm manage" on public.campaign_members;
create policy "members gm select" on public.campaign_members for select to authenticated
  using (user_id = auth.uid() or public.is_campaign_member(campaign_id));
create policy "members gm insert" on public.campaign_members for insert to authenticated
  with check (
    (role = 'gm' and user_id = auth.uid() and exists (select 1 from public.campaigns c where c.id = campaign_id and c.gm_id = auth.uid()))
    or public.is_campaign_gm(campaign_id)
  );
create policy "members gm update" on public.campaign_members for update to authenticated
  using (public.is_campaign_gm(campaign_id)) with check (public.is_campaign_gm(campaign_id));
create policy "members gm delete" on public.campaign_members for delete to authenticated
  using (public.is_campaign_gm(campaign_id));

drop policy if exists "invitations gm" on public.invitations;
create policy "invitations gm select" on public.invitations for select to authenticated
  using (public.is_campaign_gm(campaign_id));
create policy "invitations gm insert" on public.invitations for insert to authenticated
  with check (public.is_campaign_gm(campaign_id) and created_by = auth.uid());
create policy "invitations gm update" on public.invitations for update to authenticated
  using (public.is_campaign_gm(campaign_id)) with check (public.is_campaign_gm(campaign_id));
create policy "invitations gm delete" on public.invitations for delete to authenticated
  using (public.is_campaign_gm(campaign_id));

drop policy if exists "characters select" on public.characters;
create policy "characters select" on public.characters for select to authenticated
  using (
    owner_id = auth.uid()
    or (public.is_campaign_member(campaign_id) and (not is_private or public.is_campaign_gm(campaign_id)))
  );

drop policy if exists "characters update" on public.characters;
create policy "characters owner update" on public.characters for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create or replace function public.gm_set_character_private(p_character_id uuid, p_is_private boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_campaign uuid;
begin
  select campaign_id into v_campaign from public.characters where id = p_character_id;
  if v_campaign is null or not public.is_campaign_gm(v_campaign) then
    raise exception 'Only this campaign GM may change character visibility';
  end if;
  update public.characters set is_private = p_is_private, updated_at = now()
    where id = p_character_id and campaign_id = v_campaign;
end $$;
revoke all on function public.gm_set_character_private(uuid, boolean) from public;
grant execute on function public.gm_set_character_private(uuid, boolean) to authenticated;

-- The join RPC remains the only player path to join an existing campaign.
-- It validates the invitation code, expiry and use limit under SECURITY DEFINER.

ALTER TABLE public.characters ADD COLUMN IF NOT EXISTS saving_throws jsonb NOT NULL DEFAULT '[]'::jsonb;
