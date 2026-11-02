-- Colegio comodín "COLEGIO POR ASIGNAR": todo usuario nuevo queda vinculado a él hasta que un administrador
-- le asigne un colegio real (sin colegio real no se puede activar a estudiantes, profesores ni coordinadores).
-- SQL/preicfes.sql ya incluye estos cambios; este script es solo para bases creadas antes con el dump anterior.
-- Es idempotente: puede ejecutarse varias veces.
--   psql "$DATABASE_URL" -f SQL/migrations/003_colegio_por_asignar.sql
--   docker compose exec -T db psql -U preicfes_app -d preicfes < SQL/migrations/003_colegio_por_asignar.sql

BEGIN;

-- El id es fijo: la API lo conoce como PLACEHOLDER_INSTITUTION_ID (src/utils/institution-membership.js).
INSERT INTO public.institucion (id_institucion, nombre, estado, fecha_actualizacion)
VALUES ('00000000-0000-4000-8000-000000000001', 'COLEGIO POR ASIGNAR', 'ACTIVA', CURRENT_TIMESTAMP)
ON CONFLICT (id_institucion) DO NOTHING;

-- Usuarios existentes sin colegio activo: se vinculan al comodín sin cambiar su estado.
INSERT INTO public.usuario_institucion (id_usuario_institucion, id_institucion, id_usuario, id_rol_institucional)
SELECT gen_random_uuid(), '00000000-0000-4000-8000-000000000001', u.id_usuario, u.id_rol
  FROM public.usuario u
  JOIN public.rol r ON r.id_rol = u.id_rol
 WHERE r.codigo IN ('ESTUDIANTE', 'PROFESOR', 'GESTOR_INSTITUCIONAL')
   AND NOT EXISTS (SELECT 1 FROM public.usuario_institucion ui WHERE ui.id_usuario = u.id_usuario AND ui.estado = 'ACTIVA')
ON CONFLICT (id_institucion, id_usuario) DO UPDATE SET estado = 'ACTIVA', fecha_desvinculacion = NULL;

COMMIT;
