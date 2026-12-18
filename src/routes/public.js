import { Router } from 'express';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { areaPerformanceQuery, scopedCtes } from '../utils/analytics.js';
import { pageColumns } from '../utils/institution-page.js';
import { PLACEHOLDER_INSTITUTION_ID } from '../utils/institution-membership.js';
import { asyncHandler, HttpError, parseLimit, sendData } from '../utils/http.js';

/*
 * Página pública de los colegios: sin sesión. Solo existe si el gestor activó `publica` y el colegio está ACTIVA.
 * Las estadísticas son siempre agregadas (nunca nombres ni intentos individuales) y no se publican cifras de rendimiento
 * hasta que haya al menos MIN_MUESTRA estudiantes evaluados, para no exponer a personas en colegios pequeños.
 */
const router = Router();
const MIN_MUESTRA = env.PUBLIC_MIN_SAMPLE;
router.use((_req, res, next) => { res.set('Cache-Control', 'public, max-age=60'); next(); });

router.get('/colegios', asyncHandler(async (req, res) => {
  const params = [PLACEHOLDER_INSTITUTION_ID];
  let search = '';
  if (req.query.q) { params.push(`%${String(req.query.q).slice(0, 100)}%`); search = `AND (i.nombre ILIKE $${params.length} OR i.ciudad ILIKE $${params.length})`; }
  params.push(parseLimit(req.query.limit, 24));
  const result = await query(
    `SELECT p.slug, i.nombre, i.ciudad, i.logo_url AS "logoUrl", p.eslogan, p.color_principal AS "colorPrincipal"
       FROM institucion_pagina p JOIN institucion i ON i.id_institucion = p.id_institucion
      WHERE p.publica AND i.estado = 'ACTIVA' AND i.id_institucion <> $1 ${search}
      ORDER BY i.nombre LIMIT $${params.length}`,
    params,
  );
  sendData(res, result.rows);
}));

router.get('/colegios/:slug', asyncHandler(async (req, res) => {
  const found = await query(
    `SELECT i.id_institucion AS id, i.nombre, i.correo, i.telefono, i.direccion, i.ciudad, i.logo_url AS "logoUrl", ${pageColumns}
       FROM institucion_pagina p JOIN institucion i ON i.id_institucion = p.id_institucion
      WHERE p.slug = $1 AND p.publica AND i.estado = 'ACTIVA' AND i.id_institucion <> $2`,
    [String(req.params.slug).toLowerCase().slice(0, 60), PLACEHOLDER_INSTITUTION_ID],
  );
  const school = found.rows[0];
  if (!school) throw new HttpError(404, 'Página no encontrada', 'NOT_FOUND');

  let estadisticas = null;
  if (school.mostrarEstadisticas) {
    const { sql, params } = scopedCtes(school.id, {});
    const areaQuery = areaPerformanceQuery(school.id, {});
    const [people, overall, monthly, areas] = await Promise.all([
      query(
        `SELECT r.codigo AS rol, count(*)::int AS total FROM usuario_institucion ui JOIN rol r ON r.id_rol = ui.id_rol_institucional
          WHERE ui.id_institucion = $1 AND ui.estado = 'ACTIVA' GROUP BY r.codigo`, [school.id]),
      query(
        `${sql} SELECT count(*)::int AS intentos, count(DISTINCT id_estudiante)::int AS estudiantes, round(avg(porcentaje), 2) AS promedio FROM intentos`, params),
      query(
        `${sql} SELECT date_trunc('month', fecha_finalizacion)::date AS periodo, count(*)::int AS intentos, count(DISTINCT id_estudiante)::int AS estudiantes,
                       round(avg(porcentaje), 2) AS promedio
                  FROM intentos WHERE fecha_finalizacion >= date_trunc('month', CURRENT_TIMESTAMP) - INTERVAL '5 months' GROUP BY 1 ORDER BY 1`, params),
      school.mostrarAreas ? query(areaQuery.sql, areaQuery.params) : { rows: [] },
    ]);
    const total = (role) => people.rows.find((row) => row.rol === role)?.total ?? 0;
    const sample = overall.rows[0].estudiantes;
    const enough = sample >= MIN_MUESTRA;
    estadisticas = {
      estudiantes: total('ESTUDIANTE'),
      profesores: total('PROFESOR'),
      muestraSuficiente: enough,
      minimoEstudiantes: MIN_MUESTRA,
      intentosFinalizados: enough ? overall.rows[0].intentos : null,
      estudiantesEvaluados: enough ? sample : null,
      promedioPorcentaje: enough ? overall.rows[0].promedio : null,
      porMes: enough ? monthly.rows.filter((row) => row.estudiantes >= MIN_MUESTRA).map(({ periodo, intentos, promedio }) => ({ periodo, intentos, promedioPorcentaje: promedio })) : [],
      areas: enough && school.mostrarAreas
        ? areas.rows.filter((row) => row.pruebaId && row.estudiantes >= MIN_MUESTRA)
          .map(({ pruebaId, codigo, area, porcentajeAcierto, estudiantes }) => ({ pruebaId, codigo, area, porcentajeAcierto, estudiantes }))
        : [],
    };
  }

  const { id: _id, correo, telefono, direccion, ciudad, ...publicSchool } = school;
  sendData(res, {
    ...publicSchool,
    contacto: school.mostrarContacto ? { correo, telefono, direccion, ciudad } : { ciudad },
    estadisticas,
  });
}));

export default router;
