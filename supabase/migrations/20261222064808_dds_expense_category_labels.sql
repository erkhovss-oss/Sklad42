create table public.dds_expense_category_labels (
  category text primary key,
  label text not null check (char_length(label) between 1 and 120 and label = btrim(label))
);
create unique index dds_expense_category_labels_label_key on public.dds_expense_category_labels (lower(label));
alter table public.dds_expense_category_labels enable row level security;
revoke all on public.dds_expense_category_labels from public, anon, authenticated;
grant select on public.dds_expense_category_labels to authenticated;
grant update(label) on public.dds_expense_category_labels to authenticated;
create policy dds_labels_read on public.dds_expense_category_labels for select to authenticated using ((select public.has_permission('dds')));
create policy dds_labels_rename on public.dds_expense_category_labels for update to authenticated using ((select public.has_permission('dds')) and (select public.current_warehouse_id()) is null) with check ((select public.has_permission('dds')) and (select public.current_warehouse_id()) is null);
insert into public.dds_expense_category_labels(category,label) values
('Зарплата сотрудникам','Зарплата сотрудникам'),
('ФОТ склада','ФОТ склада'),
('ФОТ администрации','ФОТ администрации'),
('ФОТ отдела продаж','ФОТ отдела продаж'),
('Расходные материалы (упаковка, скотч, этикетки)','Расходные материалы (упаковка, скотч, этикетки)'),
('Термоусадка','Термоусадка'),
('Транспорт и логистика','Транспорт и логистика'),
('Логистика на склад МП','Логистика на склад МП'),
('Забор груза','Забор груза'),
('Погрузка и разгрузка','Погрузка и разгрузка'),
('Маркетинг и реклама','Маркетинг и реклама'),
('Аренда склада','Аренда склада'),
('Налоги','Налоги'),
('Комиссии маркетплейсов','Комиссии маркетплейсов'),
('Обслуживание банка','Обслуживание банка'),
('Программное обеспечение и сервисы','Программное обеспечение и сервисы'),
('Хозяйственные расходы','Хозяйственные расходы'),
('Компенсации клиентам','Компенсации клиентам'),
('Возвраты ПВЗ','Возвраты ПВЗ'),
('Прочие расходы','Прочие расходы');
