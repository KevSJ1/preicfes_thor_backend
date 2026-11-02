-- Multitenancy por colegio: contenido propio del colegio, enlace de invitación y pruebas habilitadas.
-- SQL/preicfes.sql ya incluye estos cambios; este script es solo para bases creadas antes con el dump anterior.
-- Es idempotente: puede ejecutarse varias veces.
--   psql "$DATABASE_URL" -f SQL/migrations/002_multitenant_colegios.sql
--   docker compose exec -T db psql -U preicfes_app -d preicfes < SQL/migrations/002_multitenant_colegios.sql

BEGIN;

-- id_institucion NULL = contenido global (lo administra el super administrador y lo ven todos los colegios).
ALTER TABLE public.pregunta ADD COLUMN IF NOT EXISTS id_institucion uuid;
ALTER TABLE public.plantilla_evaluacion ADD COLUMN IF NOT EXISTS id_institucion uuid;
ALTER TABLE public.cuestionario ADD COLUMN IF NOT EXISTS id_institucion uuid;

ALTER TABLE public.pregunta DROP CONSTRAINT IF EXISTS pregunta_id_institucion_fkey;
ALTER TABLE public.pregunta ADD CONSTRAINT pregunta_id_institucion_fkey
  FOREIGN KEY (id_institucion) REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.plantilla_evaluacion DROP CONSTRAINT IF EXISTS plantilla_evaluacion_id_institucion_fkey;
ALTER TABLE public.plantilla_evaluacion ADD CONSTRAINT plantilla_evaluacion_id_institucion_fkey
  FOREIGN KEY (id_institucion) REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.cuestionario DROP CONSTRAINT IF EXISTS cuestionario_id_institucion_fkey;
ALTER TABLE public.cuestionario ADD CONSTRAINT cuestionario_id_institucion_fkey
  FOREIGN KEY (id_institucion) REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS pregunta_id_institucion_idx ON public.pregunta USING btree (id_institucion);
CREATE INDEX IF NOT EXISTS plantilla_evaluacion_id_institucion_idx ON public.plantilla_evaluacion USING btree (id_institucion);
CREATE INDEX IF NOT EXISTS cuestionario_id_institucion_idx ON public.cuestionario USING btree (id_institucion);

-- Enlace/código con el que un coordinador invita estudiantes a su colegio.
CREATE TABLE IF NOT EXISTS public.invitacion_institucion (
    id_invitacion uuid NOT NULL PRIMARY KEY,
    id_institucion uuid NOT NULL REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE CASCADE,
    id_creada_por uuid NOT NULL REFERENCES public.usuario(id_usuario) ON UPDATE CASCADE ON DELETE RESTRICT,
    codigo character varying(80) NOT NULL,
    fecha_expiracion timestamp(3) with time zone,
    usos_maximos integer,
    usos_realizados integer DEFAULT 0 NOT NULL,
    activa boolean DEFAULT true NOT NULL,
    fecha_creacion timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT ck_invitacion_inst_limite_usos CHECK (((usos_maximos IS NULL) OR (usos_realizados <= usos_maximos))),
    CONSTRAINT ck_invitacion_inst_usos_maximos CHECK (((usos_maximos IS NULL) OR (usos_maximos > 0))),
    CONSTRAINT ck_invitacion_inst_usos_realizados CHECK ((usos_realizados >= 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS invitacion_institucion_codigo_key ON public.invitacion_institucion USING btree (codigo);
CREATE INDEX IF NOT EXISTS invitacion_institucion_id_institucion_activa_idx ON public.invitacion_institucion USING btree (id_institucion, activa);

-- Cuestionarios globales que el super administrador habilita para un colegio.
CREATE TABLE IF NOT EXISTS public.institucion_cuestionario (
    id_institucion uuid NOT NULL REFERENCES public.institucion(id_institucion) ON UPDATE CASCADE ON DELETE CASCADE,
    id_cuestionario uuid NOT NULL REFERENCES public.cuestionario(id_cuestionario) ON UPDATE CASCADE ON DELETE CASCADE,
    id_asignada_por uuid REFERENCES public.usuario(id_usuario) ON UPDATE CASCADE ON DELETE SET NULL,
    fecha_asignacion timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (id_institucion, id_cuestionario)
);
CREATE INDEX IF NOT EXISTS institucion_cuestionario_id_cuestionario_idx ON public.institucion_cuestionario USING btree (id_cuestionario);

-- Los estudiantes también se vinculan a un colegio (solo a uno activo a la vez).
CREATE OR REPLACE FUNCTION public.fn_validar_usuario_institucion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_rol VARCHAR(40);
BEGIN
  SELECT r."codigo"
    INTO v_rol
  FROM "usuario" u
  JOIN "rol" r ON r."id_rol" = u."id_rol"
  WHERE u."id_usuario" = NEW."id_usuario";

  IF v_rol IS NULL OR v_rol NOT IN ('GESTOR_INSTITUCIONAL', 'PROFESOR', 'ESTUDIANTE') THEN
    RAISE EXCEPTION
      'Solo gestores institucionales, profesores o estudiantes pueden vincularse a una institución';
  END IF;

  IF v_rol = 'ESTUDIANTE' AND NEW."estado" = 'ACTIVA' AND EXISTS (
    SELECT 1 FROM "usuario_institucion" ui
    WHERE ui."id_usuario" = NEW."id_usuario"
      AND ui."estado" = 'ACTIVA'
      AND ui."id_usuario_institucion" <> NEW."id_usuario_institucion"
  ) THEN
    RAISE EXCEPTION 'Un estudiante solo puede pertenecer a un colegio activo';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
