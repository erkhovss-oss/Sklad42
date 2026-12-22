create table public.staff_work_month_rates (
 employee_id text not null references public.employees(id),
 month date not null check (extract(day from month)=1),
 hourly_rate numeric(12,2) not null default 0 check(hourly_rate>=0),
 shift_rate numeric(12,2) not null default 0 check(shift_rate>=0),
 unit_rate numeric(12,2) not null default 0 check(unit_rate>=0),
 monthly_amount numeric(12,2) not null default 0 check(monthly_amount>=0),
 primary key(employee_id,month)
);
create table public.staff_work_entries (
 id uuid primary key default gen_random_uuid(),
 employee_id text not null references public.employees(id),
 work_date date not null,
 kind text not null check(kind in ('shift','advance','payment','bonus','deduction','extra')),
 hours numeric(5,2) not null default 0 check(hours between 0 and 24),
 units integer not null default 0 check(units between 0 and 1000000),
 amount numeric(12,2) not null default 0 check(amount>=0),
 note text not null default '' check(char_length(note)<=1000),
 voided boolean not null default false,
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now(),
 check((kind='shift' and amount=0 and (hours>0 or units>0)) or (kind<>'shift' and hours=0 and units=0 and amount>0))
);
create index staff_work_entries_employee_date on public.staff_work_entries(employee_id,work_date);
create unique index staff_work_one_shift_per_day on public.staff_work_entries(employee_id,work_date) where kind='shift' and not voided;
alter table public.staff_work_month_rates enable row level security;
alter table public.staff_work_entries enable row level security;
revoke all on public.staff_work_month_rates,public.staff_work_entries from public,anon,authenticated;
grant select on public.staff_work_month_rates,public.staff_work_entries to authenticated;
grant insert(employee_id,month,hourly_rate,shift_rate,unit_rate,monthly_amount),update(hourly_rate,shift_rate,unit_rate,monthly_amount) on public.staff_work_month_rates to authenticated;
grant insert(employee_id,work_date,kind,hours,units,amount,note),update(work_date,hours,units,amount,note,voided) on public.staff_work_entries to authenticated;
create policy work_rates_read on public.staff_work_month_rates for select to authenticated using (employee_id=(select public.current_employee_id()) or (select public.has_permission('employees')));
create policy work_rates_insert on public.staff_work_month_rates for insert to authenticated with check ((select public.has_permission('employees')));
create policy work_rates_update on public.staff_work_month_rates for update to authenticated using ((select public.has_permission('employees'))) with check ((select public.has_permission('employees')));
create policy work_entries_read on public.staff_work_entries for select to authenticated using (employee_id=(select public.current_employee_id()) or (select public.has_permission('employees')));
create policy work_entries_insert on public.staff_work_entries for insert to authenticated with check (employee_id=(select public.current_employee_id()) or (select public.has_permission('employees')));
create policy work_entries_update on public.staff_work_entries for update to authenticated using (employee_id=(select public.current_employee_id()) or (select public.has_permission('employees'))) with check (employee_id=(select public.current_employee_id()) or (select public.has_permission('employees')));