-- ============================================================
-- ClipForge · SOLO LO QUE FALTA (se puede correr varias veces)
-- Pega TODO esto en Supabase → SQL Editor → Run.
-- ============================================================

-- 1) Instagram con Login de Instagram (piloto publica Reels al perfil profesional)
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
-- Sin políticas anónimas: solo el service_role (servidor) lee/escribe estos tokens.

-- 2) Campana de notificaciones del panel
CREATE TABLE IF NOT EXISTS public.notificaciones (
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
CREATE INDEX IF NOT EXISTS notificaciones_recientes_idx ON public.notificaciones (creado_en desc);
CREATE INDEX IF NOT EXISTS notificaciones_usuario_idx ON public.notificaciones (user_id, leida, creado_en desc);
ALTER TABLE public.notificaciones ENABLE ROW LEVEL SECURITY;

-- 3) Recargar el esquema para que la API vea las tablas nuevas
NOTIFY pgrst, 'reload schema';
