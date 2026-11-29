-- Instagram con Login de Instagram: cuenta profesional conectada para publicar Reels al perfil.
-- El token se guarda encriptado con ENCRYPTION_KEY (la misma que las cuentas de Facebook).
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
