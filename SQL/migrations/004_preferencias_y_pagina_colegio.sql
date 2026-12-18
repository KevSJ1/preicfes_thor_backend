-- Preferencias de interfaz (colores y modo oscuro) y página interna/pública de cada colegio.
-- SQL/preicfes.sql ya incluye estos cambios; este script es solo para bases creadas antes con el dump anterior.
-- Es idempotente: puede ejecutarse varias veces.
--   psql "$DATABASE_URL" -f SQL/migrations/004_preferencias_y_pagina_colegio.sql
--   docker compose exec -T db psql -U preicfes_app -d preicfes < SQL/migrations/004_preferencias_y_pagina_colegio.sql

BEGIN;

-- Preferencias de interfaz por usuario: {"tema":"CLARO|OSCURO|SISTEMA","colorPrincipal":"#RRGGBB","colorAcento":"#RRGGBB"}.
-- La API valida el contenido; la base solo exige que sea un objeto JSON.
ALTER TABLE public.usuario ADD COLUMN IF NOT EXISTS preferencias_ui jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE public.usuario DROP CONSTRAINT IF EXISTS usuario_preferencias_ui_check;
ALTER TABLE public.usuario ADD CONSTRAINT usuario_preferencias_ui_check CHECK (jsonb_typeof(preferencias_ui) = 'object');

-- Página interna y pública de cada colegio. Solo el gestor del colegio (o un administrador) la edita.
-- Una fila por colegio; se crea la primera vez que se guarda la configuración. publica = false => la página pública responde 404.
CREATE TABLE IF NOT EXISTS public.institucion_pagina (
    id_institucion uuid NOT NULL PRIMARY KEY REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE CASCADE,
    slug character varying(60) NOT NULL,
    publica boolean DEFAULT false NOT NULL,
    eslogan character varying(160),
    descripcion text,
    mision text,
    vision text,
    sitio_web character varying(300),
    redes jsonb DEFAULT '{}'::jsonb NOT NULL,
    banner_url character varying(500),
    color_principal character(7),
    mostrar_contacto boolean DEFAULT true NOT NULL,
    mostrar_estadisticas boolean DEFAULT true NOT NULL,
    mostrar_areas boolean DEFAULT true NOT NULL,
    fecha_actualizacion timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT ck_institucion_pagina_slug CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT ck_institucion_pagina_color CHECK (color_principal IS NULL OR color_principal ~ '^#[0-9a-fA-F]{6}$'),
    CONSTRAINT ck_institucion_pagina_redes CHECK (jsonb_typeof(redes) = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS institucion_pagina_slug_key ON public.institucion_pagina USING btree (slug);

COMMIT;
