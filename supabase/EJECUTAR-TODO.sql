-- ClipForge · INSTALACIÓN COMPLETA para un Supabase NUEVO (BD limpia).
-- Pega TODO este archivo en Supabase > SQL Editor > New query y dale Run.
-- Se puede ejecutar más de una vez.
-- Incluye: esquema base + cola (prioridades) + progreso/estado del worker
-- + Modo Transformar + Crear con IA + buckets.



-- ============================================================
-- ARCHIVO: setup_completo.sql
-- ============================================================

-- ClipForge · TODO el SQL en un solo archivo (Partes 1 + 2).
-- Pégalo completo en Supabase > SQL Editor > New query y toca Run.
-- Se puede ejecutar más de una vez sin problema.

create extension if not exists "pgcrypto";

create table if not exists public.sources (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete cascade,
  kind         text not null check (kind in ('vod_url','upload','live','transform','text_to_video')),
  url          text,
  storage_path text,
  title        text,
  range_from   text,
  range_to     text,
  status       text not null default 'queued',
  error        text,
  created_at   timestamptz not null default now()
);
-- estados válidos (incluye 'downloading' que usa el worker)
alter table public.sources drop constraint if exists sources_status_check;
alter table public.sources add constraint sources_status_check
  check (status in ('queued','downloading','recording','transcribing','analyzing','clipping','done','error','stopped'));

-- ===== 0003 en vivo (progreso y estado del worker) =====
-- La web lee sources.progress en /en-vivo y /api/preview, y /api/health revisa stop_requested.
alter table public.sources add column if not exists stop_requested boolean not null default false;
alter table public.sources add column if not exists progress jsonb not null default '{}'::jsonb;

create table if not exists public.worker_status (
  id      int primary key default 1,
  seen_at timestamptz not null default now(),
  info    jsonb not null default '{}'::jsonb,
  constraint worker_status_single check (id = 1)
);
alter table public.worker_status enable row level security;
insert into public.worker_status (id) values (1) on conflict do nothing;

create table if not exists public.clips (
  id           uuid primary key default gen_random_uuid(),
  source_id    uuid not null references public.sources(id) on delete cascade,
  user_id      uuid references auth.users(id) on delete cascade,
  title        text not null,
  start_sec    numeric not null,
  end_sec      numeric not null,
  viral_score  int  not null check (viral_score between 0 and 100),
  reason       text,
  captions     jsonb,
  storage_path text,
  size_bytes   bigint,
  narrated     boolean not null default false,
  created_at   timestamptz not null default now()
);

create table if not exists public.rejected_moments (
  id         uuid primary key default gen_random_uuid(),
  source_id  uuid not null references public.sources(id) on delete cascade,
  title      text not null,
  score      int  not null,
  reason     text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id        bigint generated always as identity primary key,
  source_id uuid not null references public.sources(id) on delete cascade,
  at_sec    numeric not null,
  author    text,
  body      text not null
);
create index if not exists chat_messages_source_at on public.chat_messages (source_id, at_sec);

create table if not exists public.transcript_segments (
  id        bigint generated always as identity primary key,
  source_id uuid not null references public.sources(id) on delete cascade,
  start_sec numeric not null,
  end_sec   numeric not null,
  text      text not null
);
create index if not exists transcript_source_start on public.transcript_segments (source_id, start_sec);

create table if not exists public.jobs (
  id          uuid primary key default gen_random_uuid(),
  source_id   uuid not null references public.sources(id) on delete cascade,
  type        text not null check (type in ('download','record','transcribe','analyze','clip','narrate','summary','transform','text_to_video')),
  payload     jsonb not null default '{}',
  status      text not null default 'queued' check (status in ('queued','running','done','error')),
  attempts    int not null default 0,
  locked_at   timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists jobs_status_created on public.jobs (status, created_at);

create table if not exists public.settings (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  clip_seconds   int  not null default 45,
  clips_per_run  int  not null default 15,
  quality        text not null default '1080p',
  style          text not null default 'viral',
  language       text not null default 'es',
  review_minutes int  not null default 2
);

-- Realtime (se ignora si ya estaban agregadas)
do $$
declare t text;
begin
  foreach t in array array['sources','clips','rejected_moments','jobs'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- RLS activado. La app usa la service role key en el servidor, que salta RLS;
-- sin políticas, el acceso público con la anon key queda bloqueado.
alter table public.sources             enable row level security;
alter table public.clips               enable row level security;
alter table public.rejected_moments    enable row level security;
alter table public.chat_messages       enable row level security;
alter table public.transcript_segments enable row level security;
alter table public.jobs                enable row level security;
alter table public.settings            enable row level security;

drop policy if exists "own sources" on public.sources;
create policy "own sources" on public.sources for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own clips" on public.clips;
create policy "own clips" on public.clips for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own settings" on public.settings;
create policy "own settings" on public.settings for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Buckets privados de Storage
insert into storage.buckets (id, name, public) values
  ('uploads','uploads',false), ('recordings','recordings',false), ('clips','clips',false)
on conflict (id) do nothing;

-- ===== 0004 comunidad =====
-- ClipForge · comunidad. Ejecútalo en Supabase > SQL Editor. Se puede correr varias veces.

-- 1) Columnas que la API y el worker ya usan
alter table public.sources add column if not exists layout text default 'crop';
alter table public.sources add column if not exists custom_crop jsonb;
alter table public.sources add column if not exists clipper text;
alter table public.clips   add column if not exists is_public boolean not null default true;
alter table public.clips   add column if not exists clipper text;

-- 2) Tablas
create table if not exists public.suggestions (
  id uuid primary key default gen_random_uuid(),
  author text, body text not null check (char_length(body) between 5 and 500),
  votes int not null default 0, created_at timestamptz not null default now());

create table if not exists public.donors (
  id uuid primary key default gen_random_uuid(),
  name text not null, amount numeric, message text, created_at timestamptz not null default now());

create table if not exists public.programs (
  id uuid primary key default gen_random_uuid(),
  name text not null, channel_url text, schedule text, created_at timestamptz not null default now());

create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  clipper text not null, platform text not null check (platform in ('tiktok','instagram','youtube')),
  handle text not null, created_at timestamptz not null default now(),
  unique (clipper, platform));

-- 3) Contadores y ranking
create or replace function public.site_stats() returns json language sql stable as $$
  select json_build_object(
    'clips',    (select count(*) from public.clips),
    'creators', (select count(distinct clipper) from public.clips where clipper is not null),
    'users',    (select count(distinct clipper) from public.sources where clipper is not null));
$$;

create or replace function public.top_clippers(lim int default 20)
returns table (clipper text, clips bigint, best_score int, avg_score numeric) language sql stable as $$
  select clipper, count(*), max(viral_score), round(avg(viral_score),1)
  from public.clips where clipper is not null
  group by clipper order by count(*) desc, max(viral_score) desc limit lim;
$$;

-- 4) RLS (todo pasa por el servidor con la service role key)
alter table public.suggestions     enable row level security;
alter table public.donors          enable row level security;
alter table public.programs        enable row level security;
alter table public.social_accounts enable row level security;

-- ===== 0005 calidad =====

-- Opciones de cada fuente (tipo de contenido, juego, barra de progreso...). El botón "Ajustar" las reutiliza.
alter table public.sources add column if not exists options jsonb;

-- Descripción y hashtags que escribe la IA para cada clip (la web los usa al copiar para TikTok / Shorts / Reels)
alter table public.clips add column if not exists description text;
alter table public.clips add column if not exists hashtags text[];

-- ===== 0006 en vivo =====
create table if not exists public.live_commands (
  id         uuid primary key default gen_random_uuid(),
  source_id  uuid not null references public.sources(id) on delete cascade,
  kind       text not null default 'clip_now',
  seconds    int  not null default 45 check (seconds between 15 and 120),
  status     text not null default 'pending' check (status in ('pending','done','error')),
  message    text,
  clip_id    uuid,
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists live_commands_pending on public.live_commands (source_id, status, created_at);
alter table public.live_commands enable row level security;

-- 2) Canales automáticos: el worker mira cada pocos minutos si entraron en vivo y empieza a grabar solo
create table if not exists public.watch_channels (
  id             uuid primary key default gen_random_uuid(),
  name           text,
  url            text not null,
  active         boolean not null default true,
  content_type   text not null default 'auto',
  game           text,
  layout         text not null default 'crop',
  clip_seconds   int  not null default 45,
  quality        text not null default '720p',
  review_minutes int  not null default 2,
  max_new        int  not null default 3,
  progress_bar   boolean not null default false,
  clipper        text,
  last_video_id  text,
  last_checked   timestamptz,
  last_status    text,
  created_at     timestamptz not null default now()
);
alter table public.watch_channels enable row level security;

-- ===== 0007 publicación =====
-- ClipForge · Mejora 3 (paquete de publicación, miniatura, programación). Ejecútalo en Supabase > SQL Editor. Se puede correr varias veces.

-- Paquete que escribe la IA para cada clip: textos por red (TikTok, Reels/Facebook, Shorts), 3 ganchos alternativos y comentario fijado
alter table public.clips add column if not exists pack jsonb;
-- Miniatura (JPG vertical) guardada en el bucket "clips"
alter table public.clips add column if not exists thumb_path text;
-- Programación: el worker publica el clip en tu página de Facebook cuando llega la hora
alter table public.clips add column if not exists scheduled_at timestamptz;
alter table public.clips add column if not exists publish_status text check (publish_status in ('scheduled','published','error'));
alter table public.clips add column if not exists publish_error text;
alter table public.clips add column if not exists fb_video_id text;
alter table public.clips add column if not exists published_at timestamptz;
create index if not exists clips_scheduled on public.clips (scheduled_at) where publish_status = 'scheduled';

-- ===== 0008 cola (prioridades y reintentos) =====
-- El worker necesita estas columnas para elegir trabajos y reintentar; antes faltaban en este archivo.
alter table public.jobs add column if not exists priority int not null default 0;
alter table public.jobs add column if not exists run_after timestamptz;
alter table public.jobs add column if not exists max_attempts int not null default 3;
alter table public.jobs add column if not exists last_error text;
create index if not exists jobs_queue on public.jobs (status, priority desc, created_at);

-- ===== 0009 viral =====
-- ClipForge · Parte 7 (área "Hacerlo viral"). Ejecútalo en Supabase > SQL Editor. Se puede correr varias veces.

-- Análisis viral de cada clip: puntaje, veredicto, mejor título y alternativas, hashtags, texto de miniatura, riesgos
alter table public.clips add column if not exists viral jsonb;
-- pending = falta analizar | ready = listo para publicar | review = míralo tú | rejected = descartado | approved = lo aprobaste tú
alter table public.clips add column if not exists viral_status text check (viral_status in ('pending','ready','review','rejected','approved'));
-- Segunda miniatura para probar A/B
alter table public.clips add column if not exists thumb_b_path text;
-- Los clips NUEVOS nacen "pending" (los viejos quedan sin estado y no se tocan)
alter table public.clips alter column viral_status set default 'pending';
create index if not exists clips_viral_status on public.clips (viral_status) where viral_status in ('pending','ready');

-- ===== 0010 cola de publicación =====
-- ClipForge · Parte 8 (cola de publicación en Facebook, Instagram y YouTube). Ejecútalo en Supabase > SQL Editor. Se puede correr varias veces.
create table if not exists public.posts (
  id           uuid primary key default gen_random_uuid(),
  clip_id      uuid not null references public.clips(id) on delete cascade,
  network      text not null check (network in ('facebook','instagram','youtube') or network ~ '^facebook:[0-9]+$'),
  status       text not null default 'queued' check (status in ('queued','publishing','published','error','cancelled')),
  scheduled_at timestamptz not null,
  external_id  text,
  error        text,
  attempts     int not null default 0,
  published_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (clip_id, network)
);
create index if not exists posts_due on public.posts (scheduled_at) where status = 'queued';
alter table public.posts enable row level security;

-- ===== 0011 clips automáticos =====
-- ClipForge · Parte 9 (clips automáticos de lo mejor del momento). Ejecútalo en Supabase > SQL Editor. Se puede correr varias veces.
create table if not exists public.discover_feeds (
  id           uuid primary key default gen_random_uuid(),
  name         text,
  kind         text not null default 'channel' check (kind in ('channel','search')),
  target       text not null,                    -- link del canal, o texto de búsqueda
  active       boolean not null default true,
  content_type text not null default 'auto',
  game         text,
  layout       text not null default 'crop',
  clips        int  not null default 4 check (clips between 1 and 15),
  quality      text not null default '720p',
  min_minutes  int  not null default 3,
  max_minutes  int  not null default 120,
  max_age_hours int not null default 48,
  min_views    int  not null default 0,
  clipper      text,
  last_checked timestamptz,
  last_status  text,
  created_at   timestamptz not null default now()
);
create table if not exists public.discovered_videos (
  id         uuid primary key default gen_random_uuid(),
  feed_id    uuid not null references public.discover_feeds(id) on delete cascade,
  video_id   text not null,
  title      text,
  url        text,
  views      int,
  status     text not null check (status in ('queued','skipped')),
  reason     text,
  source_id  uuid,
  created_at timestamptz not null default now(),
  unique (feed_id, video_id)
);
create index if not exists discovered_recent on public.discovered_videos (created_at desc);
alter table public.discover_feeds enable row level security;
alter table public.discovered_videos enable row level security;

-- ===== 0012 mi página =====

-- Números de cada publicación (última lectura)
create table if not exists public.post_stats (
  network      text not null check (network in ('facebook','instagram','youtube') or network ~ '^facebook:[0-9]+$'),
  external_id  text not null,
  post_id      uuid,
  clip_id      uuid references public.clips(id) on delete set null,
  published_at timestamptz,
  views        int not null default 0,
  likes        int not null default 0,
  comments     int not null default 0,
  shares       int not null default 0,
  error        text,
  fetched_at   timestamptz not null default now(),
  primary key (network, external_id)
);
create index if not exists post_stats_pub on public.post_stats (published_at desc);

-- Mejores horas aprendidas (hora local de tu país). network = 'all' junta todas las redes.
create table if not exists public.best_hours (
  network    text not null,
  slot       text not null,                -- 'HH:MM'
  score      numeric not null default 0,   -- 1.0 = tu promedio
  posts      int not null default 0,
  chosen     boolean not null default false,
  explore    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (network, slot)
);

-- Seguidores por día (para ver cuánto crece tu página)
create table if not exists public.page_followers (
  network   text not null,
  day       date not null,
  followers int not null,
  primary key (network, day)
);

-- Facebook como fuente de clips automáticos
alter table public.discover_feeds drop constraint if exists discover_feeds_kind_check;
alter table public.discover_feeds add constraint discover_feeds_kind_check check (kind in ('channel','search','facebook'));

alter table public.post_stats enable row level security;
alter table public.best_hours enable row level security;
alter table public.page_followers enable row level security;

-- ===== 0013 conexiones =====
-- Guarda las llaves de tus redes. Solo el servidor (service role) puede leerlas: la web nunca las devuelve completas.
create table if not exists public.connections (
  network    text primary key check (network in ('facebook','instagram','youtube','autopilot')),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.connections enable row level security;

-- ===== 0014 hacerlo viral =====

-- Pedido que la web le deja al worker sobre un clip: {"action":"thumbs"|"reanalyze", ...}. El worker lo atiende y lo borra.
-- Si falla, queda {"error":"motivo"} para que la web lo muestre.
alter table public.clips add column if not exists viral_req jsonb;
-- Cuál miniatura se usa al publicar: a (principal) o b (la de prueba)
alter table public.clips add column if not exists thumb_choice text check (thumb_choice in ('a','b'));

-- Ajustes de la página Hacerlo viral (una sola fila, id = 1)
create table if not exists public.viral_config (
  id               int primary key check (id = 1),
  require_approval boolean not null default false,   -- true: nada entra a la cola sin que tú lo apruebes en Hacerlo viral
  updated_at       timestamptz not null default now()
);
insert into public.viral_config (id) values (1) on conflict (id) do nothing;
alter table public.viral_config enable row level security;

create index if not exists clips_viral_req on public.clips (created_at) where viral_req is not null;

-- ===== 0015 botones (clips automáticos y cola) =====

-- Una sola fila (id = 1). Cada interruptor vale:
--   true  = encendido desde la web
--   false = apagado desde la web
--   null  = nunca lo tocaste: manda lo que diga worker/.env (DISCOVER / AUTO_QUEUE), como hasta ahora
create table if not exists public.app_switches (
  id         int primary key check (id = 1),
  discover   boolean,
  auto_queue boolean,
  updated_at timestamptz not null default now()
);
insert into public.app_switches (id) values (1) on conflict (id) do nothing;
alter table public.app_switches enable row level security;

-- ===== 0016 cuentas =====

-- Solo el servidor (service role) puede leer esta tabla: la web nunca devuelve contraseñas ni la lista de cuentas.
create table if not exists public.accounts (
  id            uuid primary key default gen_random_uuid(),
  username      text not null unique check (username ~ '^[a-z0-9_.]{3,24}$'),
  display_name  text not null check (char_length(display_name) between 2 and 40),
  password_hash text not null,                     -- scrypt$sal$hash (nunca la contraseña)
  avatar        text,                              -- foto de perfil ya achicada (data:image/jpeg;base64,...)
  created_at    timestamptz not null default now(),
  last_login    timestamptz
);
alter table public.accounts enable row level security;


-- ============================================================
-- ARCHIVO: 0017_transform.sql
-- ============================================================

-- ClipForge · Modo Transformar (Anti-Penalización)
-- Ejecútalo UNA VEZ en Supabase > SQL Editor si tu base ya estaba instalada.
-- Si instalas desde cero con setup_completo.sql, estos valores ya están incluidos.
-- Se puede correr varias veces sin problema (idempotente).

-- 0) Columnas: por si la base viene de una migración antigua que no las tiene.
alter table public.sources add column if not exists kind text not null default 'vod_url';
alter table public.jobs    add column if not exists type text not null default 'download';

-- 1) Quitamos CUALQUIER check antiguo sobre sources.kind (el nombre puede variar
-- según cómo se creó la tabla) y lo volvemos a crear con 'transform' incluido.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.sources'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%(kind%'
  loop
    execute format('alter table public.sources drop constraint %I', c);
  end loop;

  alter table public.sources add constraint sources_kind_check
    check (kind in ('vod_url', 'upload', 'live', 'transform', 'text_to_video'));
end $$;

-- 2) Igual para jobs.type.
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
    check (type in ('download', 'record', 'transcribe', 'analyze', 'clip', 'narrate', 'summary', 'transform', 'text_to_video'));
end $$;

-- 3) El bucket 'uploads' ya lo crea setup_completo.sql. Esto solo lo asegura.
insert into storage.buckets (id, name, public)
  values ('uploads', 'uploads', false)
on conflict (id) do nothing;


-- ============================================================
-- ARCHIVO: 0018_ia.sql
-- ============================================================

-- ClipForge · Crear con IA (texto -> video 60 s)
-- Ejecútalo UNA VEZ si tu base ya existía antes de esta sección.
-- Si instalas desde cero con setup_completo.sql, ya está incluido. Idempotente.

-- 0) Por si se saltó 0017_transform.sql.
alter table public.sources add column if not exists kind text not null default 'vod_url';
alter table public.jobs    add column if not exists type text not null default 'download';

-- 1) sources.kind acepta 'text_to_video'.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.sources'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%(kind%'
  loop
    execute format('alter table public.sources drop constraint %I', c);
  end loop;

  alter table public.sources add constraint sources_kind_check
    check (kind in ('vod_url', 'upload', 'live', 'transform', 'text_to_video'));
end $$;

-- 2) jobs.type acepta 'text_to_video'.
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
    check (type in ('download', 'record', 'transcribe', 'analyze', 'clip', 'narrate', 'summary', 'transform', 'text_to_video'));
end $$;

-- El prompt, el estilo y la música viajan en jobs.payload / sources.options (jsonb):
-- no hacen falta columnas nuevas.


-- ============================================================
-- ARCHIVO: 0019_buscador.sql
-- ============================================================

-- ClipForge 2.0 · Buscador de clips virales en TikTok / Instagram Reels.

-- 0) Los trabajos de búsqueda no tienen una fuente de video: source_id puede ser null.
alter table public.jobs alter column source_id drop not null;

-- 1) El worker necesita un tipo de trabajo nuevo: 'search'.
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

-- 2) Una búsqueda = lo que pidió la persona + lo que encontró el worker.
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

-- ============================================================
-- ARCHIVO: 0020_autopiloto.sql (piloto automático multi-página)
-- ============================================================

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
VALUES ('autopilot', '{"enabled": false, "page_ids": [], "auto_approve": true, "max_per_run": 5}'::jsonb)
ON CONFLICT (network) DO NOTHING;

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

