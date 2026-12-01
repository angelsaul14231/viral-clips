-- ClipForge ┬╖ Formatos alternos 1:1 y 16:9.
-- El clip vertical sigue siendo el original; aqu├¡ se guardan las variantes que genera el worker.
-- Se puede correr varias veces.

alter table public.clips add column if not exists formats jsonb not null default '{}'::jsonb;

-- Reemplaza el CHECK de jobs.type para aceptar el trabajo 'format' sin perder los tipos anteriores.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%(type%'
  loop
    execute format('alter table public.jobs drop constraint %I', c.conname);
  end loop;

  alter table public.jobs add constraint jobs_type_check
    check (type in ('download','record','transcribe','analyze','clip','narrate','summary','transform','text_to_video','search','format'));
end $$;
