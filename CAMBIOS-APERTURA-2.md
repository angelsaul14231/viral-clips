# Apertura 2.0 ΓÇö Modo Original (el video real manda)

Problema: el primer segundo se amontonaban gancho en MAY├ÜSCULAS, DRAM├ôMETRO, p├írrafo de contexto y voz a volumen completo. Parec├¡a una tarjeta publicitaria y la gente hac├¡a swipe.

Cambio:

- **Cuadro 0 limpio:** el clip real entra ya, con un gancho corto en blanco (primera palabra amarilla). Nada de may├║sculas gritadas: si la IA devuelve el gancho en MAY├ÜSCULAS, se baja a lectura natural.
- **Sin DRAM├ôMETRO** en la apertura fr├¡a. El medidor qued├│ solo para el modo `card` (legado) y ya se pide que la tensi├│n la cuente el video.
- **Sin p├írrafo tapando la cara:** el contexto se dice con la voz; si se quiere texto, `ORIGINAL_CONTEXT_TEXT=1` lo pone como chip peque├▒o a partir de 1.1 s.
- **Voz detr├ís del momento:** entra ~900 ms despu├⌐s y a 0.55 de volumen (`ORIGINAL_VOICE_DELAY_MS`, `ORIGINAL_VOICE_VOLUME`). El audio original ya no se baja al 85%.
- **Sin clickbait vac├¡o:** cuando no hay gancho concreto, no se inventa ΓÇ£MIRA ESTOΓÇ¥; el clip arranca limpio.
- V├ílido tambi├⌐n para clips normales (`render.py`) y para el directo (`live.py`).

Pruebas: `test_apertura.py`, `test_gancho.py`, `test_original2.py`, `test_audio_live.py`.
