import { Router } from 'express';
import { query } from '../db/pool.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { areaPerformanceQuery, overallQuery, parseFilters, scopedCtes } from '../utils/analytics.js';
import { assertCanManageInstitution } from '../utils/access.js';
import { asyncHandler, HttpError, isUuid, parseLimit, parseOffset, requireUuidParams, sendData } from '../utils/http.js';

/*
 * Estadísticas y datos del colegio para el gestor institucional (y el administrador):
 * /institutions/:id/analytics/{resumen,areas,competencias,modalidades,cuestionarios,aulas,asignaciones,tendencia,estudiantes}.
 * Filtros comunes: desde, hasta (AAAA-MM-DD), modalidad (RAPIDO|REAL), origen (ASIGNADO|LIBRE), aulaId.
 * Cada ruta autentica por sí misma para no repetir la consulta de sesión cuando el router de instituciones también lo hace.
 */
const router = Router();
requireUuidParams(router, 'id');
const base = '/:id/analytics';
const staff = [authenticate, authorize('ADMINISTRADOR', 'GESTOR_INSTITUCIONAL')];

async function institutionScope(req) {
  assertCanManageInstitution(req.user, req.params.id);
  const exists = await query('SELECT nombre FROM institucion WHERE id_institucion = $1', [req.params.id]);
  if (!exists.rowCount) throw new HttpError(404, 'Institución no encontrada', 'NOT_FOUND');
  return { nombre: exists.rows[0].nombre, filters: parseFilters(req.query) };
}

router.get(`${base}/resumen`, ...staff, asyncHandler(async (req, res) => {
  const { nombre, filters } = await institutionScope(req);
  const id = req.params.id;
  const overall = overallQuery(id, filters);
  const attemptParams = [id];
  let attemptDates = '';
  if (filters.desde) { attemptParams.push(filters.desde); attemptDates += ` AND i.fecha_inicio >= $${attemptParams.length}::date`; }
  if (filters.hasta) { attemptParams.push(filters.hasta); attemptDates += ` AND i.fecha_inicio < $${attemptParams.length}::date + 1`; }
  const [people, classrooms, assignments, questionnaires, attemptsByState, overallRow] = await Promise.all([
    query(
      `SELECT r.codigo AS rol, count(*)::int AS total
         FROM usuario_institucion ui JOIN rol r ON r.id_rol = ui.id_rol_institucional
        WHERE ui.id_institucion = $1 AND ui.estado = 'ACTIVA' GROUP BY r.codigo`, [id]),
    query(`SELECT estado, count(*)::int AS total FROM aula WHERE id_institucion = $1 GROUP BY estado`, [id]),
    query(
      `SELECT aa.estado, count(*)::int AS total FROM asignacion_aula aa JOIN aula a ON a.id_aula = aa.id_aula
        WHERE a.id_institucion = $1 GROUP BY aa.estado`, [id]),
    query(
      `SELECT 'PROPIOS_' || c.estado AS clave, count(*)::int AS total FROM cuestionario c WHERE c.id_institucion = $1 GROUP BY c.estado
        UNION ALL SELECT 'GLOBALES_HABILITADOS', count(*)::int FROM institucion_cuestionario WHERE id_institucion = $1`, [id]),
    query(
      `SELECT i.estado, count(*)::int AS total
         FROM intento i JOIN usuario_institucion ui ON ui.id_usuario = i.id_estudiante AND ui.id_institucion = $1 AND ui.estado = 'ACTIVA'
        WHERE true ${attemptDates} GROUP BY i.estado`, attemptParams),
    query(overall.sql, overall.params),
  ]);
  const count = (rows, key, field = 'rol') => rows.find((row) => row[field] === key)?.total ?? 0;
  const students = count(people.rows, 'ESTUDIANTE');
  const evaluated = overallRow.rows[0].estudiantesEvaluados;
  sendData(res, {
    institucion: { id, nombre },
    filtros: filters,
    personas: { estudiantes: students, profesores: count(people.rows, 'PROFESOR'), gestores: count(people.rows, 'GESTOR_INSTITUCIONAL') },
    aulas: { activas: count(classrooms.rows, 'ACTIVA', 'estado'), archivadas: count(classrooms.rows, 'ARCHIVADA', 'estado'), inactivas: count(classrooms.rows, 'INACTIVA', 'estado') },
    asignaciones: Object.fromEntries(assignments.rows.map((row) => [row.estado, row.total])),
    cuestionarios: {
      propiosPublicados: count(questionnaires.rows, 'PROPIOS_PUBLICADO', 'clave'),
      propiosBorrador: count(questionnaires.rows, 'PROPIOS_BORRADOR', 'clave'),
      propiosArchivados: count(questionnaires.rows, 'PROPIOS_ARCHIVADO', 'clave'),
      globalesHabilitados: count(questionnaires.rows, 'GLOBALES_HABILITADOS', 'clave'),
    },
    intentos: {
      porEstado: Object.fromEntries(attemptsByState.rows.map((row) => [row.estado, row.total])),
      finalizados: overallRow.rows[0].intentosFinalizados,
    },
    rendimiento: {
      promedioPorcentaje: overallRow.rows[0].promedioPorcentaje,
      estudiantesEvaluados: evaluated,
      participacionPorcentaje: students ? Math.round((evaluated * 10000) / students) / 100 : 0,
      ultimoIntento: overallRow.rows[0].ultimoIntento,
    },
  });
}));

router.get(`${base}/areas`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const q = areaPerformanceQuery(req.params.id, filters);
  sendData(res, (await query(q.sql, q.params)).rows);
}));

// Detalle de una prueba (área) por competencia ICFES.
router.get(`${base}/competencias`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  if (!isUuid(req.query.pruebaId)) throw new HttpError(400, 'pruebaId es obligatorio y debe ser un UUID', 'VALIDATION_ERROR');
  const { sql, params } = scopedCtes(req.params.id, filters);
  params.push(req.query.pruebaId);
  const result = await query(
    `${sql}
     SELECT c.id_competencia AS "competenciaId", c.codigo, c.nombre,
            count(*)::int AS "preguntasEvaluadas", (count(*) FILTER (WHERE r.correcta))::int AS aciertos,
            round((count(*) FILTER (WHERE r.correcta)) * 100.0 / count(*), 2) AS "porcentajeAcierto",
            count(DISTINCT r.id_estudiante)::int AS estudiantes
       FROM respuestas r
       JOIN version_pregunta vp ON vp.id_version_pregunta = r.id_version_pregunta
       JOIN tarea t ON t.id_tarea = vp.id_tarea JOIN evidencia e ON e.id_evidencia = t.id_evidencia
       JOIN afirmacion a ON a.id_afirmacion = e.id_afirmacion JOIN competencia c ON c.id_competencia = a.id_competencia
      WHERE c.id_prueba = $${params.length}
      GROUP BY c.id_competencia, c.codigo, c.nombre ORDER BY c.nombre`,
    params,
  );
  sendData(res, result.rows);
}));

// Simulacros (REAL) y cuestionarios rápidos (RAPIDO), separando lo asignado a aulas (exámenes) de la práctica libre.
router.get(`${base}/modalidades`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const { sql, params } = scopedCtes(req.params.id, filters);
  const result = await query(
    `${sql}
     SELECT modalidad, origen, count(*)::int AS intentos, count(DISTINCT id_estudiante)::int AS estudiantes,
            count(DISTINCT id_cuestionario)::int AS cuestionarios, round(avg(porcentaje), 2) AS "promedioPorcentaje",
            max(fecha_finalizacion) AS "ultimoIntento"
       FROM intentos GROUP BY modalidad, origen ORDER BY modalidad, origen`,
    params,
  );
  sendData(res, result.rows);
}));

router.get(`${base}/cuestionarios`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const { sql, params } = scopedCtes(req.params.id, filters);
  params.push(parseLimit(req.query.limit), parseOffset(req.query.offset));
  const result = await query(
    `${sql}
     SELECT c.id_cuestionario AS id, c.nombre, m.codigo AS modalidad,
            CASE WHEN c.id_institucion IS NULL THEN 'GLOBAL' ELSE 'PROPIO' END AS ambito, c.estado,
            count(*)::int AS intentos, count(DISTINCT i.id_estudiante)::int AS estudiantes,
            round(avg(i.porcentaje), 2) AS "promedioPorcentaje", min(i.porcentaje) AS "minimoPorcentaje", max(i.porcentaje) AS "maximoPorcentaje",
            (count(*) FILTER (WHERE i.origen = 'ASIGNADO'))::int AS "intentosAsignados", max(i.fecha_finalizacion) AS "ultimoIntento"
       FROM intentos i JOIN cuestionario c ON c.id_cuestionario = i.id_cuestionario
       JOIN plantilla_evaluacion pe ON pe.id_plantilla = c.id_plantilla
       JOIN modalidad_evaluacion m ON m.id_modalidad = pe.id_modalidad
      GROUP BY c.id_cuestionario, c.nombre, m.codigo, c.id_institucion, c.estado
      ORDER BY count(*) DESC, c.nombre LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  sendData(res, result.rows);
}));

router.get(`${base}/aulas`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const { sql, params } = scopedCtes(req.params.id, { ...filters, aulaId: null });
  const result = await query(
    `${sql},
     por_aula AS (
       SELECT id_aula, count(*)::int AS intentos, count(DISTINCT id_estudiante)::int AS evaluados,
              round(avg(porcentaje), 2) AS promedio, max(fecha_finalizacion) AS ultimo
         FROM intentos WHERE id_aula IS NOT NULL GROUP BY id_aula)
     SELECT a.id_aula AS id, a.nombre, a.estado, a.id_profesor AS "profesorId", concat(p.nombres, ' ', p.apellidos) AS profesor,
            (SELECT count(*)::int FROM matricula_aula ma WHERE ma.id_aula = a.id_aula AND ma.estado = 'ACTIVA') AS matriculados,
            (SELECT count(*)::int FROM asignacion_aula aa WHERE aa.id_aula = a.id_aula) AS asignaciones,
            COALESCE(pa.intentos, 0) AS intentos, COALESCE(pa.evaluados, 0) AS "estudiantesEvaluados",
            pa.promedio AS "promedioPorcentaje", pa.ultimo AS "ultimoIntento"
       FROM aula a JOIN usuario p ON p.id_usuario = a.id_profesor LEFT JOIN por_aula pa ON pa.id_aula = a.id_aula
      WHERE a.id_institucion = $1 ORDER BY a.nombre`,
    params,
  );
  sendData(res, result.rows);
}));

router.get(`${base}/asignaciones`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const { sql, params } = scopedCtes(req.params.id, filters);
  const conditions = [];
  if (filters.aulaId) conditions.push(`aa.id_aula = $${params.indexOf(filters.aulaId) + 1}`);
  if (filters.modalidad) conditions.push(`m.codigo = $${params.indexOf(filters.modalidad) + 1}`);
  params.push(parseLimit(req.query.limit), parseOffset(req.query.offset));
  const result = await query(
    `${sql},
     por_asignacion AS (
       SELECT id_asignacion, count(*)::int AS intentos, count(DISTINCT id_estudiante)::int AS presentaron, round(avg(porcentaje), 2) AS promedio
         FROM intentos WHERE id_asignacion IS NOT NULL GROUP BY id_asignacion)
     SELECT aa.id_asignacion AS id, aa.estado, aa.fecha_apertura AS "fechaApertura", aa.fecha_cierre AS "fechaCierre",
            a.id_aula AS "aulaId", a.nombre AS aula, concat(p.nombres, ' ', p.apellidos) AS profesor,
            c.id_cuestionario AS "cuestionarioId", c.nombre AS cuestionario, m.codigo AS modalidad,
            (SELECT count(*)::int FROM matricula_aula ma WHERE ma.id_aula = a.id_aula AND ma.estado = 'ACTIVA') AS matriculados,
            COALESCE(pa.presentaron, 0) AS presentaron, COALESCE(pa.intentos, 0) AS intentos, pa.promedio AS "promedioPorcentaje"
       FROM asignacion_aula aa
       JOIN aula a ON a.id_aula = aa.id_aula AND a.id_institucion = $1
       JOIN usuario p ON p.id_usuario = a.id_profesor
       JOIN cuestionario c ON c.id_cuestionario = aa.id_cuestionario
       JOIN plantilla_evaluacion pe ON pe.id_plantilla = c.id_plantilla
       JOIN modalidad_evaluacion m ON m.id_modalidad = pe.id_modalidad
       LEFT JOIN por_asignacion pa ON pa.id_asignacion = aa.id_asignacion
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      ORDER BY aa.fecha_apertura DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  sendData(res, result.rows);
}));

// Evolución por semana o mes de los intentos finalizados.
router.get(`${base}/tendencia`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const grain = { semana: 'week', mes: 'month' }[req.query.granularidad ?? 'mes'];
  if (!grain) throw new HttpError(400, 'granularidad debe ser semana o mes', 'VALIDATION_ERROR');
  const { sql, params } = scopedCtes(req.params.id, filters);
  const result = await query(
    `${sql}
     SELECT date_trunc('${grain}', fecha_finalizacion)::date AS periodo, count(*)::int AS intentos,
            count(DISTINCT id_estudiante)::int AS estudiantes, round(avg(porcentaje), 2) AS "promedioPorcentaje",
            (count(*) FILTER (WHERE modalidad = 'RAPIDO'))::int AS rapidos, (count(*) FILTER (WHERE modalidad = 'REAL'))::int AS simulacros,
            (count(*) FILTER (WHERE origen = 'ASIGNADO'))::int AS asignados, (count(*) FILTER (WHERE origen = 'LIBRE'))::int AS libres
       FROM intentos GROUP BY 1 ORDER BY 1`,
    params,
  );
  sendData(res, result.rows);
}));

const studentOrder = {
  promedio: 'agg.promedio', intentos: 'COALESCE(agg.intentos, 0)', ultimo: 'agg.ultimo', nombre: `concat(u.apellidos, ' ', u.nombres)`,
};

// Rendimiento por estudiante (datos nominales: solo gestor y administrador). `sinActividad=true` lista a quienes no han presentado nada.
router.get(`${base}/estudiantes`, ...staff, asyncHandler(async (req, res) => {
  const { filters } = await institutionScope(req);
  const orderBy = studentOrder[req.query.orden ?? 'nombre'];
  if (!orderBy) throw new HttpError(400, `orden debe ser ${Object.keys(studentOrder).join(', ')}`, 'VALIDATION_ERROR');
  if (req.query.dir !== undefined && !['asc', 'desc'].includes(req.query.dir)) throw new HttpError(400, 'dir debe ser asc o desc', 'VALIDATION_ERROR');
  const direction = req.query.dir ?? (req.query.orden && req.query.orden !== 'nombre' ? 'desc' : 'asc');
  const { sql, params } = scopedCtes(req.params.id, filters);
  params.push(parseLimit(req.query.limit), parseOffset(req.query.offset));
  const result = await query(
    `${sql},
     agg AS (
       SELECT id_estudiante, count(*)::int AS intentos, round(avg(porcentaje), 2) AS promedio, max(fecha_finalizacion) AS ultimo
         FROM intentos GROUP BY id_estudiante)
     SELECT u.id_usuario AS id, u.nombres, u.apellidos, u.correo,
            COALESCE(agg.intentos, 0) AS intentos, agg.promedio AS "promedioPorcentaje", agg.ultimo AS "ultimoIntento"
       FROM usuario_institucion ui
       JOIN usuario u ON u.id_usuario = ui.id_usuario
       JOIN rol r ON r.id_rol = ui.id_rol_institucional AND r.codigo = 'ESTUDIANTE'
       LEFT JOIN agg ON agg.id_estudiante = u.id_usuario
      WHERE ui.id_institucion = $1 AND ui.estado = 'ACTIVA' ${req.query.sinActividad === 'true' ? 'AND agg.id_estudiante IS NULL' : ''}
      ORDER BY ${orderBy} ${direction === 'desc' ? 'DESC NULLS LAST' : 'ASC NULLS LAST'}, u.apellidos, u.nombres
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  sendData(res, result.rows);
}));

export default router;
