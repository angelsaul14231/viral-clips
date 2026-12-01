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
