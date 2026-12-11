-- HR letters: a formal letter to one employee (performance review, warning,
-- memo) that they read in Sentro, sign to acknowledge, and reply to in writing.
-- CC addresses are visible on the letter and get the email; BCC addresses are
-- kept in their own admin-only table so the employee can never read them.
--
-- Run once in the Supabase SQL editor BEFORE pushing the app code. Safe to re-run.

create table if not exists public.hub_hr_letters (
  id uuid primary key default gen_random_uuid(),
  contractor_id uuid not null references public.hub_users(id) on delete cascade,
  subject text not null,
  body text not null,                               -- emailBody markup (## heading, - list, **bold**)
  cc text[] not null default '{}',                  -- visible to the employee
  sender_name text not null,                        -- who the letter is from, e.g. the owner
  signature_required boolean not null default true,
  reply_by date,
  signed_name text,
  signed_at timestamptz,
  response text,
  responded_at timestamptz,
  issued_by uuid references public.hub_users(id),
  created_at timestamptz not null default now()
);

create index if not exists hub_hr_letters_contractor_idx
  on public.hub_hr_letters (contractor_id, created_at desc);

create table if not exists public.hub_hr_letter_bcc (
  letter_id uuid primary key references public.hub_hr_letters(id) on delete cascade,
  emails text[] not null default '{}'
);

alter table public.hub_hr_letters enable row level security;
alter table public.hub_hr_letter_bcc enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'hub_hr_letters' and policyname = 'Employees can view own letters') then
    create policy "Employees can view own letters" on public.hub_hr_letters
      for select using (contractor_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'hub_hr_letters' and policyname = 'Admins manage letters') then
    create policy "Admins manage letters" on public.hub_hr_letters
      for all using (exists (select 1 from public.hub_users where id = auth.uid() and role in ('admin', 'owner', 'hr')));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'hub_hr_letter_bcc' and policyname = 'Admins manage letter bcc') then
    create policy "Admins manage letter bcc" on public.hub_hr_letter_bcc
      for all using (exists (select 1 from public.hub_users where id = auth.uid() and role in ('admin', 'owner', 'hr')));
  end if;
end $$;

-- Employees can't update the table directly (they could rewrite the letter).
-- These let them sign once and reply once, on their own letter only.
create or replace function public.sign_hr_letter(p_letter_id uuid, p_signed_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(trim(p_signed_name), '') = '' then
    raise exception 'Type your full name to sign.';
  end if;
  update hub_hr_letters
     set signed_name = trim(p_signed_name), signed_at = now()
   where id = p_letter_id
     and contractor_id = auth.uid()
     and signed_at is null;
  if not found then
    raise exception 'This letter was already signed.';
  end if;
end $$;

create or replace function public.reply_to_hr_letter(p_letter_id uuid, p_response text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(trim(p_response), '') = '' then
    raise exception 'Write your reply before sending.';
  end if;
  update hub_hr_letters
     set response = trim(p_response), responded_at = now()
   where id = p_letter_id
     and contractor_id = auth.uid()
     and responded_at is null
     and (not signature_required or signed_at is not null);
  if not found then
    raise exception 'Sign the letter first, or this letter already has your reply.';
  end if;
end $$;

revoke all on function public.sign_hr_letter(uuid, text) from public, anon;
revoke all on function public.reply_to_hr_letter(uuid, text) from public, anon;
grant execute on function public.sign_hr_letter(uuid, text) to authenticated;
grant execute on function public.reply_to_hr_letter(uuid, text) to authenticated;

select count(*) as letters_on_file from public.hub_hr_letters;
