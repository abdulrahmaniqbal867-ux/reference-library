-- ============================================================
-- 0003: Failed-upload tracking (Storage Monitoring, Section 11)
-- ============================================================
-- Records a row whenever an upload or reference-save fails, so the
-- Storage monitor can show "N uploads failed" and you can retry.
-- No fake stats: the count is read live by the storage-monitor
-- function, not hardcoded.

create table upload_failures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  title text,
  media_path text,
  error text,
  retry_count int not null default 0,
  created_at timestamptz not null default now(),
  resolved_at timestamptz          -- set when the upload is retried OK
);
create index upload_failures_user_idx on upload_failures(user_id) where resolved_at is null;

alter table upload_failures enable row level security;
create policy uf_own on upload_failures for all using (user_id = auth.uid());

-- An admin can review everyone's failures.
create policy uf_admin on upload_failures for select using (current_role() = 'admin');

-- ------------------------------------------------------------
-- Retention note (Section 9): the 30-day auto-purge of bin items is
-- enforced by the `bin-purge` edge function (BIN_RETENTION_DAYS).
-- No DB trigger needed; the schedule is the single source of truth.
-- ------------------------------------------------------------
