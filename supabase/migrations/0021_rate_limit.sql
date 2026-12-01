-- ClipForge ┬╖ Rate limit distribuido (login del panel y sesi├│n de Facebook).
-- Reemplaza al contador en memoria: en serverless cada instancia tiene el suyo.
-- Se puede correr varias veces.

create table if not exists public.rate_limit (
  clave          text primary key,
  intentos       int not null,
  ventana_inicio timestamptz not null default now()
);

create or replace function public.rl_hit(p_clave text, p_max int, p_ventana_seg int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_intentos int;
begin
  insert into public.rate_limit as r (clave, intentos, ventana_inicio)
  values (p_clave, 1, now())
  on conflict (clave) do update set
    intentos = case when r.ventana_inicio < now() - make_interval(secs => p_ventana_seg) then 1 else r.intentos + 1 end,
    ventana_inicio = case when r.ventana_inicio < now() - make_interval(secs => p_ventana_seg) then now() else r.ventana_inicio end
  returning intentos into v_intentos;
  return v_intentos <= p_max;
end;
$$;

revoke all on function public.rl_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.rl_hit(text, int, int) to service_role;
