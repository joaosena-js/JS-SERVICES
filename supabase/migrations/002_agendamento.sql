-- Roda a rotina diária às 4h de Manaus (8h UTC), dentro do próprio Supabase.
create extension if not exists pg_cron;
select cron.schedule('rotina-diaria-atendimento', '0 8 * * *', 'select public.rotina_diaria()');
