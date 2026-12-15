-- Newsletter audience: every email that has contacted Huna or one of the sites we
-- built, kept per site. The same address on two sites is two rows, so each site's
-- list stays separate, and unsubscribing from one site leaves the others alone.
--
-- Run once in the Supabase SQL editor BEFORE deploying newsletter-intake.
-- Safe to run more than once. Ends with a backfill and a count per site.

-- ── Sites ──────────────────────────────────────────────────────────────────
create table if not exists newsletter_sites (
  slug text primary key,                 -- 'huna', 'rsvp-studio', 'hulma', ...
  name text not null,                    -- shown as the sender name
  website text,
  -- Other sites send contacts to newsletter-intake with this key. It only lets a
  -- site add contacts to its own list, nothing else.
  intake_key text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

insert into newsletter_sites (slug, name, website) values
  ('huna',            'Huna Creatives',     'https://hunacreatives.com'),
  ('rsvp-studio',     'The RSVP Studio',    'https://thersvpstudio.com'),
  ('asana',           'Asana Studio',       'https://asanaormoc.com'),
  ('fs-architects',   'FS Architects',      'https://fsarchitects.ph'),
  ('hulma',           'Hulma Cebu',         'https://hulmacebu.com'),
  ('obra',            'Obra Majoralia',     'https://obramajoralia.com'),
  ('gel-at-30',       'Gel at 30',          'https://gelat30.com'),
  ('tercel-at-41',    'Tercel at 41',       'https://tercelat41.com'),
  ('claudy-at-30',    'Claudy at 30',       'https://claudyat30.com'),
  ('carlo-and-trixia','Carlo & Trixia',     'https://carloandtrixia.com'),
  ('francesjash',     'Frances Jash',       'https://francesjash.thersvpstudio.com')
on conflict (slug) do nothing;

-- ── Contacts ───────────────────────────────────────────────────────────────
create table if not exists newsletter_contacts (
  id bigint generated always as identity primary key,
  site text not null references newsletter_sites(slug) on update cascade,
  email text not null,                   -- always lowercased
  name text,
  phone text,
  -- How they reached the site: contact_form, meta_lead, quotation, proposal,
  -- questionnaire, client, invoice, enquiry, booking, rsvp, signup, import ...
  sources text[] not null default '{}',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  status text not null default 'subscribed'
    check (status in ('subscribed', 'unsubscribed', 'bounced', 'complained')),
  status_changed_at timestamptz,
  unsubscribe_token uuid not null unique default gen_random_uuid(),
  notes text,
  created_at timestamptz not null default now(),
  unique (site, email)
);
create index if not exists newsletter_contacts_site_status on newsletter_contacts (site, status);
create index if not exists newsletter_contacts_email on newsletter_contacts (email);

alter table newsletter_sites enable row level security;
alter table newsletter_contacts enable row level security;
drop policy if exists "Admins manage newsletter sites" on newsletter_sites;
create policy "Admins manage newsletter sites" on newsletter_sites
  for all using (is_hub_admin()) with check (is_hub_admin());
drop policy if exists "Admins manage newsletter contacts" on newsletter_contacts;
create policy "Admins manage newsletter contacts" on newsletter_contacts
  for all using (is_hub_admin()) with check (is_hub_admin());

-- ── Add or update one contact ──────────────────────────────────────────────
-- Merges sources, keeps the earliest first-seen and latest last-seen, fills a
-- missing name/phone, and never re-subscribes someone who unsubscribed.
create or replace function newsletter_upsert(
  p_site text, p_email text, p_name text default null, p_phone text default null,
  p_source text default null, p_seen timestamptz default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e text := lower(trim(coalesce(p_email, '')));
  seen timestamptz := coalesce(p_seen, now());
begin
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then return; end if;
  if e like '%@hunacreatives.com' then return; end if;
  -- Our own team never goes on Huna's list.
  if p_site = 'huna' and exists (select 1 from hub_users where lower(email) = e) then return; end if;
  if not exists (select 1 from newsletter_sites where slug = p_site) then return; end if;

  insert into newsletter_contacts (site, email, name, phone, sources, first_seen_at, last_seen_at)
  values (p_site, e, nullif(left(trim(p_name), 120), ''), nullif(left(trim(p_phone), 40), ''),
          case when p_source is null then '{}'::text[] else array[p_source] end, seen, seen)
  on conflict (site, email) do update set
    name = coalesce(newsletter_contacts.name, excluded.name),
    phone = coalesce(newsletter_contacts.phone, excluded.phone),
    sources = array(select distinct s from unnest(newsletter_contacts.sources || excluded.sources) s order by s),
    first_seen_at = least(newsletter_contacts.first_seen_at, excluded.first_seen_at),
    last_seen_at = greatest(newsletter_contacts.last_seen_at, excluded.last_seen_at);
end $$;

-- A field that may hold several addresses ("a@x.com, b@y.com").
create or replace function newsletter_upsert_list(
  p_site text, p_emails text, p_name text default null, p_source text default null, p_seen timestamptz default null
) returns void
language plpgsql security definer set search_path = public as $$
declare one text;
begin
  for one in select trim(x) from regexp_split_to_table(coalesce(p_emails, ''), '[,;\s]+') x loop
    if one <> '' then perform newsletter_upsert(p_site, one, p_name, null, p_source, p_seen); end if;
  end loop;
end $$;

revoke all on function newsletter_upsert(text, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function newsletter_upsert_list(text, text, text, text, timestamptz) from public, anon, authenticated;
-- Only the server (newsletter-intake, with the service role) may call these directly.
grant execute on function newsletter_upsert(text, text, text, text, text, timestamptz) to service_role;
grant execute on function newsletter_upsert_list(text, text, text, text, timestamptz) to service_role;

-- ── Huna's own sources, kept in sync by triggers ───────────────────────────
-- Each trigger swallows its own errors: a newsletter problem must never stop a
-- lead, quote or invoice from saving.

create or replace function newsletter_from_contact_submission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(NEW.source, '') = 'meta_lead'
     and coalesce((NEW.meta_payload ->> 'is_test')::boolean, false) then return NEW; end if;
  perform newsletter_upsert('huna', NEW.email, NEW.name, NEW.phone,
    case when NEW.source = 'meta_lead' then 'meta_lead' else 'contact_form' end, NEW.created_at);
  return NEW;
exception when others then
  raise warning 'newsletter_from_contact_submission: %', sqlerrm; return NEW;
end $$;
drop trigger if exists newsletter_contact_submissions on contact_submissions;
create trigger newsletter_contact_submissions after insert or update of email on contact_submissions
  for each row execute function newsletter_from_contact_submission();

create or replace function newsletter_from_proposal() returns trigger
language plpgsql security definer set search_path = public as $$
declare src text := case when NEW.doc_type = 'proposal' then 'proposal' else 'quotation' end;
begin
  perform newsletter_upsert_list('huna', NEW.to_email, NEW.client_name, src, NEW.created_at);
  perform newsletter_upsert_list('huna', NEW.cc_email, null, src, NEW.created_at);
  return NEW;
exception when others then
  raise warning 'newsletter_from_proposal: %', sqlerrm; return NEW;
end $$;
drop trigger if exists newsletter_proposals on hub_proposals;
create trigger newsletter_proposals after insert or update of to_email, cc_email on hub_proposals
  for each row execute function newsletter_from_proposal();

create or replace function newsletter_from_questionnaire() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform newsletter_upsert('huna', NEW.client_email, NEW.client_name, null, 'questionnaire', NEW.created_at);
  perform newsletter_upsert_list('huna', array_to_string(coalesce(NEW.cc_emails, '{}'), ','), null, 'questionnaire', NEW.created_at);
  return NEW;
exception when others then
  raise warning 'newsletter_from_questionnaire: %', sqlerrm; return NEW;
end $$;
drop trigger if exists newsletter_questionnaires on hub_questionnaires;
create trigger newsletter_questionnaires after insert or update of client_email, cc_emails on hub_questionnaires
  for each row execute function newsletter_from_questionnaire();

create or replace function newsletter_from_project() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform newsletter_upsert_list('huna', NEW.contact_email, NEW.client_name, 'client', NEW.created_at);
  return NEW;
exception when others then
  raise warning 'newsletter_from_project: %', sqlerrm; return NEW;
end $$;
drop trigger if exists newsletter_projects on hub_projects;
create trigger newsletter_projects after insert or update of contact_email on hub_projects
  for each row execute function newsletter_from_project();

create or replace function newsletter_from_payment_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform newsletter_upsert_list('huna', NEW.to_email, NEW.client_name, 'invoice', NEW.created_at);
  perform newsletter_upsert('huna', NEW.payer_email, NEW.payer_name, null, 'invoice', NEW.created_at);
  return NEW;
exception when others then
  raise warning 'newsletter_from_payment_link: %', sqlerrm; return NEW;
end $$;
drop trigger if exists newsletter_payment_links on hub_invoice_payment_links;
create trigger newsletter_payment_links after insert or update of to_email, payer_email on hub_invoice_payment_links
  for each row execute function newsletter_from_payment_link();

-- ── Counts per site for the Audience page ──────────────────────────────────
create or replace function newsletter_site_counts()
returns table (site text, subscribed bigint, total bigint)
language sql security definer set search_path = public stable as $$
  select s.slug,
         count(c.id) filter (where c.status = 'subscribed'),
         count(c.id)
  from newsletter_sites s left join newsletter_contacts c on c.site = s.slug
  where is_hub_admin()
  group by s.slug
$$;
grant execute on function newsletter_site_counts() to authenticated;

-- ── Backfill everyone already in the hub ───────────────────────────────────
do $$
declare r record;
begin
  for r in select * from contact_submissions loop
    if coalesce(r.source, '') = 'meta_lead' and coalesce((r.meta_payload ->> 'is_test')::boolean, false) then continue; end if;
    perform newsletter_upsert('huna', r.email, r.name, r.phone,
      case when r.source = 'meta_lead' then 'meta_lead' else 'contact_form' end, r.created_at);
  end loop;
  for r in select * from hub_proposals loop
    perform newsletter_upsert_list('huna', r.to_email, r.client_name, case when r.doc_type = 'proposal' then 'proposal' else 'quotation' end, r.created_at);
    perform newsletter_upsert_list('huna', r.cc_email, null, case when r.doc_type = 'proposal' then 'proposal' else 'quotation' end, r.created_at);
  end loop;
  for r in select * from hub_questionnaires loop
    perform newsletter_upsert('huna', r.client_email, r.client_name, null, 'questionnaire', r.created_at);
    perform newsletter_upsert_list('huna', array_to_string(coalesce(r.cc_emails, '{}'), ','), null, 'questionnaire', r.created_at);
  end loop;
  for r in select * from hub_projects where contact_email is not null loop
    perform newsletter_upsert_list('huna', r.contact_email, r.client_name, 'client', r.created_at);
  end loop;
  for r in select * from hub_invoice_payment_links loop
    perform newsletter_upsert_list('huna', r.to_email, r.client_name, 'invoice', r.created_at);
    perform newsletter_upsert('huna', r.payer_email, r.payer_name, null, 'invoice', r.created_at);
  end loop;
end $$;

-- What landed, by how they reached us.
select s as source, count(*) from newsletter_contacts, unnest(sources) s where site = 'huna' group by s
union all
select 'TOTAL huna contacts', count(*) from newsletter_contacts where site = 'huna'
order by 2 desc;
