/**
 * Campaign data layer: CRUD + membership + invitation join flow.
 * All access goes through Supabase with RLS enforcing permissions.
 */
import { supabase } from './supabase';
import type { Campaign } from './types';

export interface CampaignWithRole extends Campaign {
  my_role: 'gm' | 'player';
}

function slugify(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40) || 'campaign';
  return `${base}-${Math.random().toString(36).slice(2, 8)}`;
}

interface MembershipRow {
  campaign_id: string;
  role: string;
  campaign: Campaign | Campaign[] | null;
}

/** Campaigns the current user belongs to (or created). */
export async function listMyCampaigns(userId: string): Promise<CampaignWithRole[]> {
  const { data: memberships, error } = await supabase
    .from('campaign_members')
    .select('campaign_id, role, campaign:campaigns(*)')
    .eq('user_id', userId);
  if (error) throw error;
  return ((memberships ?? []) as unknown as MembershipRow[])
    .map((m) => {
      const c = Array.isArray(m.campaign) ? m.campaign[0] : m.campaign;
      return c && { ...c, my_role: m.role as 'gm' | 'player' };
    })
    .filter((c): c is CampaignWithRole => Boolean(c));
}

export async function createCampaign(name: string, description: string, gmId: string): Promise<Campaign> {
  const { data, error } = await supabase
    .from('campaigns')
    .insert({ name, description, slug: slugify(name), gm_id: gmId })
    .select()
    .single();
  if (error) throw error;
  const campaign = data as Campaign;
  // Creator becomes GM member row.
  const { error: memErr } = await supabase
    .from('campaign_members')
    .insert({ campaign_id: campaign.id, user_id: gmId, role: 'gm' });
  if (memErr) throw memErr;
  return campaign;
}

export interface Invitation {
  id: string;
  campaign_id: string;
  code: string;
  invited_email: string | null;
  expires_at: string;
  max_uses: number;
  uses: number;
}

export async function createInvitation(campaignId: string, createdBy: string, invitedEmail?: string): Promise<Invitation> {
  const { data, error } = await supabase
    .from('invitations')
    .insert({ campaign_id: campaignId, created_by: createdBy, invited_email: invitedEmail ?? null })
    .select()
    .single();
  if (error) throw error;
  return data as Invitation;
}

export async function listInvitations(campaignId: string): Promise<Invitation[]> {
  const { data, error } = await supabase
    .from('invitations')
    .select('*')
    .eq('campaign_id', campaignId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Invitation[];
}

/** Join via access code (validated server-side by the join_campaign_by_code RPC). */
export async function joinByCode(code: string): Promise<string> {
  const { data, error } = await supabase.rpc('join_campaign_by_code', { p_code: code.trim().toLowerCase() });
  if (error) throw error;
  return data as string;
}

export interface CampaignMember {
  user_id: string;
  role: string;
  joined_at: string;
  profile: { display_name: string; avatar_url: string | null; online: boolean } | null;
}

export async function listMembers(campaignId: string): Promise<CampaignMember[]> {
  const { data, error } = await supabase
    .from('campaign_members')
    .select('user_id, role, joined_at, profile:profiles!campaign_members_user_id_fkey(display_name, avatar_url, online)')
    .eq('campaign_id', campaignId);
  if (error) throw error;
  return (data ?? []) as unknown as CampaignMember[];
}
