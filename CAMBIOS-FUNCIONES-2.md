# Funciones nuevas (cierre de pendientes)

Bro, esto es lo que faltaba y ya qued├│ metido sin tocar el render vertical que ya funcionaba.

## 1) Campana de notificaciones
- Tabla `notificaciones` (migraci├│n `0024_notificaciones.sql`).
- El worker avisa cuando sale un clip, un TOP, un video IA, un clip del directo o una publicaci├│n.
- El piloto autom├ítico tambi├⌐n deja aviso.
- Campana arriba con contador, panel desplegable, ΓÇ£Marcar todasΓÇ¥ y link directo al clip.
- Si la migraci├│n a├║n no corre, la campana sale vac├¡a pero el panel no se rompe.

## 2) Exportar SRT / VTT
- Botones **SRT** y **VTT** en el editor.
- Se generan en el navegador desde las palabras con timestamps que ya guarda el worker.
- Agrupa por pausas y por hablante; sin `#fyp`, sin inventos.

## 3) Formatos 1:1 y 16:9
- Botones **Γù╗ 1:1** y **Γû¡ 16:9** en el editor.
- Encolan un trabajo `format`; el worker genera la variante con fondo difuminado y la guarda en `clips.formats`.
- El original 1080├ù1920 nunca se sobrescribe.
- Links de descarga en el editor y en cada tarjeta de la biblioteca.
- Filtro ΓÇ£Con 1:1 / 16:9ΓÇ¥ en la biblioteca.
- Migraci├│n `0025_formatos.sql`.

## 4) Filtros de biblioteca
- Estado: publicados / programados / sin publicar.
- Duraci├│n: hasta 30 s, 31ΓÇô60 s, m├ís de 60 s.
- Score, b├║squeda por t├¡tulo, orden y bot├│n ΓÇ£Limpiar filtrosΓÇ¥.

## 5) Migraciones
- `PEGAR-AHORA.sql` y `EJECUTAR-TODO.sql` ya incluyen `0021`ΓÇô`0025`.
- `0021` rate limit, `0022` idempotencia del piloto, `0023` cach├⌐ de m├⌐tricas, `0024` notificaciones, `0025` formatos.

## Verificaci├│n
- `npm run build`: OK (37 p├íginas + rutas API).
- Suites Python: 32/34 pasan en local; las 2 restantes (`test_parte3.py`, `test_parte4.py`) ya fallaban en el commit limpio por diferencias de entorno (wave de Python 3.12 y fallback GPU).
- Nuevos: `test_captions.mjs` (10 checks) y `worker/test_formatos.py` (11 checks con ffmpeg real).
- SQL validado con `pglast`: 25 y 138 statements, sin errores de parseo.

## Ojo
- Falta ejecutar el SQL en Supabase: el navegador est├í en la pantalla de login. Cuando entres, pega `supabase/PEGAR-AHORA.sql` en SQL Editor ΓåÆ Run.
- Falta confirmar si la p├ígina de publicaci├│n debe ser MONEY TOOLS `2188373035422926` (la config actual sigue en `309073702283774`).
- Docker no estaba disponible en esta sesi├│n; el contenedor no se recre├│ ni se reinici├│.
