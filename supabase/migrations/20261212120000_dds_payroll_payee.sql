ALTER TABLE public.dds_entries
  ADD COLUMN IF NOT EXISTS payee_employee_id text,
  ADD COLUMN IF NOT EXISTS payee_employee_name text;
