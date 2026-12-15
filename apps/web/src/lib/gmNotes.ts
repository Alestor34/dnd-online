/**
 * GM private notes. The gm_notes table has RLS that only allows the
 * campaign's GM to see or touch rows - players get an empty list even if they
 * try to query it directly.
 */
import { supabase } from './supabase';

export interface GmNote {
  id: string;
  campaign_id: string;
  author_id: string;
  title: string;
  body: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export async function listNotes(campaignId: string): Promise<GmNote[]> {
  const { data, error } = await supabase
    .from('gm_notes')
    .select('*')
    .eq('campaign_id', campaignId)
    .order('pinned', { ascending: false })
    .order('updated_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as GmNote[];
}

export async function addNote(campaignId: string, authorId: string, title: string, body: string): Promise<GmNote> {
  const { data, error } = await supabase
    .from('gm_notes')
    .insert({ campaign_id: campaignId, author_id: authorId, title: title || 'Note', body })
    .select()
    .single();
  if (error) throw error;
  return data as GmNote;
}

export async function deleteNote(id: string): Promise<void> {
  const { error } = await supabase.from('gm_notes').delete().eq('id', id);
  if (error) throw error;
}
