-- Reference Library — Supabase migration
-- Run this in the Supabase SQL editor (or via supabase db push)
-- Requires: Supabase with Auth enabled (Email or any provider)

-- ============================================================
-- 1. CATEGORIES (hierarchical: main -> subcategories)
-- ============================================================
create table categories (
  id text primary key,              -- slug, e.g. "nature", "mountains"
  user_id uuid not null default auth.uid(),
  name text not null,
  slug text not null unique,
  parent_id text references categories(id) on delete cascade,
  description text,
  icon text,                        -- emoji or icon key
  color text,                       -- hex colour for UI chips
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index categories_parent_idx on categories(parent_id);
create index categories_user_idx on categories(user_id);

-- ============================================================
-- 2. REFERENCES (core media items)
-- ============================================================
create table references (
  id text primary key,              -- permanent unique ID (uuid string)
  user_id uuid not null default auth.uid(),
  title text not null,
  description text,
  source_url text,                 -- where it was found
  type text not null check (type in ('image','video')),
  media_path text not null,        -- storage path, e.g. "media/xxx.jpg"
  poster_path text,                -- storage path for video poster
  width int,
  height int,
  duration int,                    -- seconds, video only
  category_id text not null references categories(id) on delete restrict,
  subcategory_id text,             -- nullable; a subcategory slug
  tags text[] not null default '{}',
  visual_style text,
  dominant_colors text[],
  use_cases text[],
  ai_analysis jsonb,               -- full AI response when available
  ai_confidence numeric,
  ai_needs_review boolean not null default false,
  is_favourite boolean not null default false,
  is_archived boolean not null default false,
  deleted_at timestamptz,          -- recycle bin; null = active
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index references_user_idx on references(user_id);
create index references_category_idx on references(category_id);
create index references_fav_idx on references(user_id, is_favourite) where is_favourite;
create index references_deleted_idx on references(user_id, deleted_at) where deleted_at is not null;
create index references_search_idx on references using gin (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(description,'') || ' ' || array_to_string(tags, ' ')));

-- ============================================================
-- 3. COLLECTIONS + many-to-many membership
-- ============================================================
create table collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  name text not null,
  description text,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table collection_items (
  collection_id uuid not null references collections(id) on delete cascade,
  reference_id text not null references references(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (collection_id, reference_id)
);
create index collection_items_ref_idx on collection_items(reference_id);

-- ============================================================
-- 4. REPLACEMENT HISTORY
-- ============================================================
create table replacement_history (
  id uuid primary key default gen_random_uuid(),
  reference_id text not null references references(id) on delete cascade,
  old_media_path text not null,
  old_poster_path text,
  old_description text,           -- JSON snapshot of pre-replace fields
  replaced_at timestamptz not null default now()
);
create index replacement_history_ref_idx on replacement_history(reference_id);

-- ============================================================
-- 5. VIEW HISTORY (recently viewed)
-- ============================================================
create table view_history (
  user_id uuid not null default auth.uid(),
  reference_id text not null references references(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (user_id, reference_id)
);

-- ============================================================
-- 6. INSPIRATION TOOLS
-- ============================================================
create table tools (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  name text not null,
  url text not null,
  description text,
  icon_url text,
  category text,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- ============================================================
-- 7. BACKUP HISTORY
-- ============================================================
create table backup_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  kind text not null check (kind in ('auto','manual')),
  db_path text,                   -- storage path of db dump
  media_bucket text,
  status text not null default 'running' check (status in ('running','ok','failed')),
  error text,
  created_at timestamptz not null default now()
);

-- ============================================================
-- 8. PROFILES / ROLES
-- ============================================================
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  role text not null default 'member' check (role in ('admin','member')),
  display_name text,
  created_at timestamptz not null default now()
);
-- auto-create a profile row + seed the category tree + default tools
-- on signup. Seeding happens here (trigger, real user id) rather than in
-- a bare `insert` because auth.uid() is NULL when a migration runs in
-- the dashboard SQL editor. Every new user gets their own copy.
create or replace function handle_new_user() returns trigger language plpgsql security definer as $$
begin
  insert into profiles (id, display_name) values (new.id, new.email);
  perform seed_user_data(new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- per-user seed: 8 main categories + subcategories, and the default
-- inspiration tools. Idempotent (on conflict do nothing).
create or replace function seed_user_data(p_uid uuid) returns void language plpgsql security definer as $$
begin
  insert into categories (id, user_id, name, slug, parent_id) values
    -- main
    ('nature', p_uid, 'Nature & Landscapes', 'nature', null),
    ('architecture', p_uid, 'Architecture & Spaces', 'architecture', null),
    ('web', p_uid, 'Website Design', 'web', null),
    ('ui', p_uid, 'UI & Visual Effects', 'ui', null),
    ('branding', p_uid, 'Branding & Graphics', 'branding', null),
    ('people', p_uid, 'People & Fashion', 'people', null),
    ('motion', p_uid, 'Motion & Animation', 'motion', null),
    ('social', p_uid, 'Social & Video', 'social', null),
    -- subcategories
    ('mountains', p_uid, 'Mountains and coast', 'mountains', 'nature'),
    ('desert', p_uid, 'Desert and dunes', 'desert', 'nature'),
    ('hills', p_uid, 'Hills, fields and trees', 'hills', 'nature'),
    ('forest', p_uid, 'Forests and mist', 'forest', 'nature'),
    ('arch', p_uid, 'Architecture sites', 'arch', 'architecture'),
    ('webdesign', p_uid, 'Website designs', 'webdesign', 'web'),
    ('heroes', p_uid, 'Landing page heroes', 'heroes', 'web'),
    ('travel', p_uid, 'Travel site concepts', 'travel', 'web'),
    ('brand', p_uid, 'Brand, product and property sites', 'brand', 'web'),
    ('footers', p_uid, 'Website footers', 'footers', 'web'),
    ('glass', p_uid, 'Glass, cards and 3D', 'glass', 'ui'),
    ('uiinteractions', p_uid, 'UI interactions', 'uiinteractions', 'ui'),
    ('logos', p_uid, 'Logos and identity', 'logos', 'branding'),
    ('posters', p_uid, 'Posters and brand visuals', 'posters', 'branding'),
    ('mascots', p_uid, 'Mascots and 3D characters', 'mascots', 'branding'),
    ('skiers', p_uid, 'Ski and outerwear portraits', 'skiers', 'people'),
    ('eyewear', p_uid, 'Eyewear and headgear', 'eyewear', 'people'),
    ('motionshowcase', p_uid, 'Motion showcases', 'motionshowcase', 'motion'),
    ('reels', p_uid, 'Social reels', 'reels', 'social')
  on conflict (id) do nothing;

  insert into tools (user_id, name, url, description, sort_order) values
    (p_uid, 'Awwwards', 'https://www.awwwards.com/', 'Awarded websites', 0),
    (p_uid, 'Behance', 'https://www.behance.net/', 'Creative work showcase', 1),
    (p_uid, 'Dribbble', 'https://dribbble.com/', 'Design shots and UI', 2),
    (p_uid, 'Pinterest', 'https://www.pinterest.com/', 'Inspiration boards', 3),
    (p_uid, 'Godly', 'https://godly.site/', 'Premium web design', 4),
    (p_uid, 'SiteInspire', 'https://www.siteinspire.com/', 'Web design inspiration', 5),
    (p_uid, 'Mobbin', 'https://mobbin.com/', 'App UI patterns', 6),
    (p_uid, 'Land-book', 'https://land-book.com/', 'Landing page designs', 7),
    (p_uid, 'Lapa Ninja', 'https://www.lanapa.ninja/', 'Landing page templates', 8)
  on conflict do nothing;
end $$;
grant execute on function seed_user_data to anon, authenticated;

-- ============================================================
-- 9. ROW LEVEL SECURITY
-- ============================================================
alter table categories enable row level security;
alter table references enable row level security;
alter table collections enable row level security;
alter table collection_items enable row level security;
alter table replacement_history enable row level security;
alter table view_history enable row level security;
alter table tools enable row level security;
alter table backup_history enable row level security;
alter table profiles enable row level security;

-- helper: current role
create or replace function current_role() returns text language sql stable security definer as $$
  select role from profiles where id = auth.uid()
$$;
grant execute on function current_role() to anon, authenticated;

-- categories
create policy cat_own on categories for all using (user_id = auth.uid());
create policy cat_admin on categories for all using (current_role() = 'admin') with check (current_role() = 'admin');

-- references
create policy ref_own on references for all using (user_id = auth.uid());
create policy ref_admin on references for all using (current_role() = 'admin') with check (current_role() = 'admin');

-- collections
create policy col_own on collections for all using (user_id = auth.uid());
create policy colitems_own on collection_items for all using (
  exists (select 1 from collections c where c.id = collection_items.collection_id and c.user_id = auth.uid())
);

-- replacement history / view history / tools / backups
create policy rh_own on replacement_history for all using (
  exists (select 1 from references r where r.id = replacement_history.reference_id and r.user_id = auth.uid())
);
create policy vh_own on view_history for all using (user_id = auth.uid());
create policy tools_own on tools for all using (user_id = auth.uid());
create policy backup_own on backup_history for all using (user_id = auth.uid() or current_role() = 'admin');
create policy profiles_read on profiles for select using (id = auth.uid() or current_role() = 'admin');

-- ============================================================
-- 10. STORAGE BUCKETS
-- ============================================================
insert into storage.buckets (id, name, public) values
  ('media', 'media', true),
  ('thumbs', 'thumbs', true),
  ('backups', 'backups', false)
on conflict (id) do nothing;

create policy media_rw on storage.objects for all using (
  bucket_id in ('media','thumbs') and auth.uid()::text = (storage.foldername(name))[1]
);
create policy media_public_read on storage.objects for select using (
  bucket_id in ('media','thumbs')
);

-- ============================================================
-- 11. SEED: 8 MAIN CATEGORIES + SUBCATEGORIES + DEFAULT TOOLS
-- ============================================================
-- Seeding is NOT done here with a bare `insert` because auth.uid() is
-- NULL when a migration runs in the dashboard SQL editor (NOT NULL on
-- user_id would abort). Instead every new user's category tree and
-- default tools are created by the signup trigger -> seed_user_data(),
-- defined in section 8 above. This is a SOLO personal library; the
-- single-user `categories` (id = slug, global PK) design is
-- intentional. See MULTI-USER NOTES in MIGRATION.md.

-- ============================================================
-- 12. TRIGGERS: updated_at + backup retention
-- ============================================================
create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger trg_refs_updated before update on references for each row execute function set_updated_at();
create trigger trg_cats_updated before update on categories for each row execute function set_updated_at();
