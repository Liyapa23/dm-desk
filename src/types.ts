export interface AutomationConfig {
  trigger: { type: 'comment' | 'dm'; scope: 'post' | 'any' | 'next'; mediaId: string | null; match: 'word' | 'contains' | 'exact' | 'any'; keywords: string[] };
  publicReply: { on: boolean; variants: string[] };
  opening: { on: boolean; text: string; button: string };
  follow: { on: boolean; text: string; againText: string; button: string };
  email: { on: boolean; text: string; againText: string; sendAnyway: boolean };
  final: { on: boolean; text: string; linkLabel: string; linkUrl: string };
  oncePerPerson: boolean;
  tag: string;
}

export type Mode = 'test' | 'live';

export interface Automation {
  id: number; account_id: number; name: string; status: 'draft' | 'on' | 'paused' | 'archived'; config: AutomationConfig;
  effective_from: number | null; bound_media_id: string | null; turn: number; note: string | null; created_at: number; updated_at: number;
}

export interface Account {
  id: number; ig_user_id: string; username: string; name: string | null; mode: Mode; connected_at: number;
  token_state: 'ok' | 'broken'; token_saved_at: number; token_error: string | null;
  cap_private_hour: number; cap_dm_hour: number; cap_public_hour: number; cap_day: number;
  last_check_at: number | null; next_messages_at: number; next_posts_at: number; backoff_until: number; backoff_n: number; slow: number;
  last_error: string | null; last_error_at: number | null; plain_private: number;
}

export interface Contact {
  id: number; account_id: number; igsid: string | null; comment_user_id: string | null; username: string | null; name: string | null;
  follows: number | null; email: string | null; profile_at: number | null; opted_out_at: number | null; automation_id: number | null;
  last_inbound_at: number | null; last_message_at: number | null; last_preview: string | null; last_direction: string | null;
  unread: number; needs_you: string | null; created_at: number;
}

export interface Run {
  id: number; account_id: number; automation_id: number; contact_id: number; mode: Mode; comment_id: string | null; message_id: string | null;
  step: 'tap' | 'follow' | 'email' | 'checking' | 'sending' | 'finished'; status: 'active' | 'done' | 'skipped' | 'failed' | 'stopped' | 'needs_you';
  note: string | null; follow_ok: number; follow_asks: number; email_ok: number; email_asks: number;
  created_at: number; updated_at: number;
}

export interface Outbox {
  id: number; account_id: number; run_id: number | null; automation_id: number | null; contact_id: number | null;
  kind: 'public_reply' | 'private_reply' | 'dm'; purpose: string; comment_id: string | null; mode: Mode; text: string;
  button: string | null; link: string | null; status: string; reason: string | null; waiting: string | null;
  created_at: number; attempted_at: number | null; message_id: string | null; tries: number; refusals: number; client_key: string | null;
}

/** An error whose words are safe and useful to show to the owner. */
export class Plain extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'Plain';
    this.status = status;
  }
}
