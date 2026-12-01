alter table public.jobs alter column source_id drop not null;

-- Buscador: permite el tipo 'search' y crea las tablas de búsquedas.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%(type%'
  loop
    execute format('alter table public.jobs drop constraint %I', c);
  end loop;

  alter table public.jobs add constraint jobs_type_check
    check (type in ('download','record','transcribe','analyze','clip','narrate','summary','transform','text_to_video','search'));
end $$;

create table if not exists public.clip_searches (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid references auth.users(id) on delete cascade,
  query         text,
  networks      text[] not null default array['tiktok','instagram'],
  accounts      text[] not null default '{}',
  links         text[] not null default '{}',
  min_views     int not null default 10000,
  max_age_hours int not null default 72,
  max_results   int not null default 10,
  auto_queue    int not null default 5,
  content_type  text not null default 'auto',
  publish_fb    boolean not null default true,
  status        text not null default 'queued' check (status in ('queued','running','done','error')),
  found         int not null default 0,
  queued        int not null default 0,
  error         text,
  created_at    timestamptz not null default now(),
  finished_at   timestamptz
);

create table if not exists public.clip_search_results (
  id         uuid primary key default gen_random_uuid(),
  search_id  uuid not null references public.clip_searches(id) on delete cascade,
  network    text not null check (network in ('tiktok','instagram')),
  video_id   text not null,
  url        text,
  title      text,
  views      int not null default 0,
  likes      int not null default 0,
  comments   int not null default 0,
  duration   int not null default 0,
  posted_at  timestamptz,
  score      int not null default 0,
  velocity   numeric not null default 0,
  status     text not null default 'found' check (status in ('found','queued','skipped','rejected')),
  reason     text,
  source_id  uuid references public.sources(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (search_id, network, video_id)
);

create index if not exists clip_search_results_rank on public.clip_search_results (search_id, score desc);
create index if not exists clip_searches_recent on public.clip_searches (created_at desc);

alter table public.clip_searches enable row level security;
alter table public.clip_search_results enable row level security;

-- Piloto automático: abre los CHECK de connections/posts para 'autopilot' y 'facebook:<id>'.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint AS pc
    WHERE pc.conrelid = 'public.connections'::regclass
      AND pc.contype = 'c'
      AND pg_get_constraintdef(pc.oid) ILIKE '%network%'
  LOOP
    EXECUTE format('ALTER TABLE public.connections DROP CONSTRAINT %I', c.conname);
  END LOOP;

  FOR c IN
    SELECT conname FROM pg_constraint AS pc
    WHERE pc.conrelid = 'public.posts'::regclass
      AND pc.contype = 'c'
      AND pg_get_constraintdef(pc.oid) ILIKE '%network%'
  LOOP
    EXECUTE format('ALTER TABLE public.posts DROP CONSTRAINT %I', c.conname);
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.connections'::regclass AND conname = 'connections_network_check') THEN
    ALTER TABLE public.connections ADD CONSTRAINT connections_network_check
      CHECK (network IN ('facebook','instagram','youtube','autopilot'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.posts'::regclass AND conname = 'posts_network_check') THEN
    ALTER TABLE public.posts ADD CONSTRAINT posts_network_check
      CHECK (network IN ('facebook','instagram','youtube') OR network ~ '^facebook:[0-9]+$');
  END IF;
END $$;

INSERT INTO public.connections (network, data)
VALUES ('autopilot', '{"enabled": false, "page_ids": [], "auto_approve": true, "max_per_run": 5, "instagram": false}'::jsonb)
ON CONFLICT (network) DO NOTHING;

-- Instagram con LOGIN PROPIO: el piloto publica Reels directo al perfil profesional conectado.
-- El token se guarda encriptado; nunca se expone al navegador.
CREATE TABLE IF NOT EXISTS public.cuentas_ig (
  id bigserial PRIMARY KEY,
  ig_user_id text NOT NULL UNIQUE,
  username text NOT NULL DEFAULT '',
  account_type text,
  token_encriptado text NOT NULL,
  token_expira_en timestamptz,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  token_invalido_en timestamptz
);
ALTER TABLE public.cuentas_ig ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ARCHIVO: 0021_rate_limit.sql
-- ============================================================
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


-- ============================================================
-- ARCHIVO: 0022_autopiloto_idempotencia.sql
-- ============================================================
-- ClipForge ┬╖ Idempotencia del piloto autom├ítico.
-- Si Facebook public├│ pero la respuesta se perdi├│, un reintento devuelve el id
-- guardado en vez de subir el Reel otra vez. Se puede correr varias veces.

create table if not exists public.autopiloto_publicaciones (
  post_id      text not null,
  page_id      text not null,
  facebook_id  text not null,
  creado_en    timestamptz not null default now(),
  primary key (post_id, page_id)
);

alter table public.autopiloto_publicaciones enable row level security;


-- ============================================================
-- ARCHIVO: 0023_metricas_posts.sql
-- ============================================================
-- ClipForge ┬╖ Cach├⌐ de m├⌐tricas de Facebook/Instagram.
-- La pantalla de insights ya intenta usar esta tabla; sin ella funciona pero sin historial.
-- Se puede correr varias veces.

create table if not exists public.metricas_posts (
  propietario_fb_id  text not null,
  post_fb_id         text not null,
  pagina_id          text,
  pagina_nombre      text,
  post_programado_id bigint,
  tipo               text,
  titulo             text,
  publicado_en       timestamptz,
  vistas             integer,
  alcance            integer,
  reacciones         integer,
  comentarios        integer,
  compartidos        integer,
  permalink          text,
  fuente             text,
  error              text,
  actualizado_en     timestamptz not null default now(),
  primary key (propietario_fb_id, post_fb_id)
);

create index if not exists metricas_posts_actualizado_idx on public.metricas_posts (actualizado_en desc);
alter table public.metricas_posts enable row level security;


-- ============================================================
-- ARCHIVO: 0024_notificaciones.sql
-- ============================================================
-- ClipForge ┬╖ Campana de notificaciones.
-- Guarda los avisos del worker (clip listo, publicaci├│n, error) para la campana del panel.
-- Se puede correr varias veces.

create table if not exists public.notificaciones (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references auth.users(id) on delete cascade,
  clip_id     uuid,
  titulo      text not null,
  cuerpo      text,
  url         text,
  tipo        text not null default 'info' check (tipo in ('info', 'ok', 'error', 'publicacion')),
  leida       boolean not null default false,
  creado_en   timestamptz not null default now()
);

create index if not exists notificaciones_recientes_idx on public.notificaciones (creado_en desc);
create index if not exists notificaciones_usuario_idx on public.notificaciones (user_id, leida, creado_en desc);

alter table public.notificaciones enable row level security;


-- ============================================================
-- ARCHIVO: 0025_formatos.sql
-- ============================================================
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

