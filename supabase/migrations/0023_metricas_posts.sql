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
