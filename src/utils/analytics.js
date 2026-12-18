import { HttpError, isUuid } from './http.js';

/*
 * Analítica por colegio. Todas las cifras salen de intentos FINALIZADOS de estudiantes con vinculación ACTIVA al colegio
 * (libres y asignados). El porcentaje es aciertos / total de ítems del cuestionario, igual que vista_resultado_intento,
 * pero se calcula aquí acotado al colegio para no agregar toda la base. No equivale a un puntaje oficial del ICFES.
 * "Área" = prueba ICFES (tarea → evidencia → afirmación → competencia → prueba; si la pregunta no tiene tarea, por tema → componente).
 */

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const modalities = ['RAPIDO', 'REAL'];
const origins = ['ASIGNADO', 'LIBRE'];

function parseDate(value, name) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !dateOnly.test(value) || Number.isNaN(Date.parse(value))) {
    throw new HttpError(400, `${name} debe tener formato AAAA-MM-DD`, 'VALIDATION_ERROR');
  }
  return value;
}

/** Filtros comunes (query string): desde, hasta, modalidad (RAPIDO|REAL), origen (ASIGNADO|LIBRE), aulaId. */
export function parseFilters(q) {
  const filters = { desde: parseDate(q.desde, 'desde'), hasta: parseDate(q.hasta, 'hasta'), modalidad: null, origen: null, aulaId: null };
  if (filters.desde && filters.hasta && filters.desde > filters.hasta) throw new HttpError(400, 'desde no puede ser posterior a hasta', 'VALIDATION_ERROR');
  if (q.modalidad !== undefined && q.modalidad !== '') {
    if (!modalities.includes(q.modalidad)) throw new HttpError(400, `modalidad debe ser ${modalities.join(' o ')}`, 'VALIDATION_ERROR');
    filters.modalidad = q.modalidad;
  }
  if (q.origen !== undefined && q.origen !== '') {
    if (!origins.includes(q.origen)) throw new HttpError(400, `origen debe ser ${origins.join(' o ')}`, 'VALIDATION_ERROR');
    filters.origen = q.origen;
  }
  if (q.aulaId !== undefined && q.aulaId !== '') {
    if (!isUuid(q.aulaId)) throw new HttpError(400, 'aulaId inválido', 'VALIDATION_ERROR');
    filters.aulaId = q.aulaId;
  }
  return filters;
}

/**
 * Prefijo `WITH` con tres CTE reutilizables y sus parámetros ($1 = colegio):
 *  - base:      intentos finalizados del colegio ya filtrados.
 *  - respuestas: un renglón por ítem de cada intento (con `correcta`).
 *  - intentos:  un renglón por intento con total, correctas y porcentaje.
 * Un CTE que la consulta final no usa no se ejecuta.
 */
export function scopedCtes(institutionId, filters = {}) {
  const params = [institutionId];
  const where = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  if (filters.desde) where.push(`i.fecha_finalizacion >= ${add(filters.desde)}::date`);
  if (filters.hasta) where.push(`i.fecha_finalizacion < ${add(filters.hasta)}::date + 1`);
  if (filters.aulaId) where.push(`oi.id_aula = ${add(filters.aulaId)}`);
  if (filters.origen === 'ASIGNADO') where.push('oi.id_asignacion IS NOT NULL');
  if (filters.origen === 'LIBRE') where.push('oi.id_asignacion IS NULL');
  if (filters.modalidad) where.push(`m.codigo = ${add(filters.modalidad)}`);
  const sql = `
    WITH base AS (
      SELECT i.id_intento, i.id_estudiante, i.fecha_inicio, i.fecha_finalizacion,
             oi.id_cuestionario, oi.id_asignacion, oi.id_aula, m.codigo AS modalidad,
             CASE WHEN oi.id_asignacion IS NULL THEN 'LIBRE' ELSE 'ASIGNADO' END AS origen
        FROM intento i
        JOIN usuario_institucion ui ON ui.id_usuario = i.id_estudiante AND ui.id_institucion = $1 AND ui.estado = 'ACTIVA'
        JOIN vista_origen_intento oi ON oi.id_intento = i.id_intento
        JOIN cuestionario c ON c.id_cuestionario = oi.id_cuestionario
        JOIN plantilla_evaluacion pe ON pe.id_plantilla = c.id_plantilla
        JOIN modalidad_evaluacion m ON m.id_modalidad = pe.id_modalidad
       WHERE i.estado = 'FINALIZADO' ${where.map((w) => `AND ${w}`).join(' ')}
    ),
    respuestas AS (
      SELECT b.*, ic.id_item, ic.id_version_pregunta,
             COALESCE(ri.id_opcion IS NOT NULL AND ri.id_opcion = cr.id_opcion, false) AS correcta
        FROM base b
        JOIN sesion_cuestionario sc ON sc.id_cuestionario = b.id_cuestionario
        JOIN item_cuestionario ic ON ic.id_sesion_cuestionario = sc.id_sesion_cuestionario
        LEFT JOIN respuesta_intento ri ON ri.id_intento = b.id_intento AND ri.id_item = ic.id_item
        LEFT JOIN clave_respuesta cr ON cr.id_version_pregunta = ic.id_version_pregunta
    ),
    intentos AS (
      SELECT id_intento, id_estudiante, fecha_inicio, fecha_finalizacion, id_cuestionario, id_asignacion, id_aula, modalidad, origen,
             count(*)::int AS total, (count(*) FILTER (WHERE correcta))::int AS correctas,
             round((count(*) FILTER (WHERE correcta)) * 100.0 / count(*), 2) AS porcentaje
        FROM respuestas
       GROUP BY id_intento, id_estudiante, fecha_inicio, fecha_finalizacion, id_cuestionario, id_asignacion, id_aula, modalidad, origen
    )`;
  return { sql, params };
}

/** Une `respuestas r` con su área: deja disponibles `p` (prueba) y `ar.id_prueba`. */
export const areaJoin = `
  LEFT JOIN version_pregunta vp ON vp.id_version_pregunta = r.id_version_pregunta
  LEFT JOIN LATERAL (SELECT COALESCE(
      (SELECT c.id_prueba FROM tarea t JOIN evidencia e ON e.id_evidencia = t.id_evidencia
         JOIN afirmacion a ON a.id_afirmacion = e.id_afirmacion JOIN competencia c ON c.id_competencia = a.id_competencia
        WHERE t.id_tarea = vp.id_tarea),
      (SELECT co.id_prueba FROM version_pregunta_tema vt JOIN tema te ON te.id_tema = vt.id_tema
         JOIN componente co ON co.id_componente = te.id_componente
        WHERE vt.id_version_pregunta = vp.id_version_pregunta ORDER BY co.id_prueba LIMIT 1)) AS id_prueba) ar ON true
  LEFT JOIN prueba p ON p.id_prueba = ar.id_prueba`;

/** Consulta de rendimiento por área (prueba ICFES). Devuelve { sql, params } lista para `query`. */
export function areaPerformanceQuery(institutionId, filters) {
  const { sql, params } = scopedCtes(institutionId, filters);
  return {
    params,
    sql: `${sql}
      SELECT p.id_prueba AS "pruebaId", p.codigo, COALESCE(p.nombre, 'Sin área asignada') AS area,
             count(*)::int AS "preguntasEvaluadas", (count(*) FILTER (WHERE r.correcta))::int AS aciertos,
             round((count(*) FILTER (WHERE r.correcta)) * 100.0 / count(*), 2) AS "porcentajeAcierto",
             count(DISTINCT r.id_estudiante)::int AS estudiantes, count(DISTINCT r.id_intento)::int AS intentos
        FROM respuestas r ${areaJoin}
       GROUP BY p.id_prueba, p.codigo, p.nombre
       ORDER BY p.nombre NULLS LAST`,
  };
}

/** Resumen general (promedio, intentos y estudiantes evaluados) del colegio. */
export function overallQuery(institutionId, filters) {
  const { sql, params } = scopedCtes(institutionId, filters);
  return {
    params,
    sql: `${sql}
      SELECT count(*)::int AS "intentosFinalizados", count(DISTINCT id_estudiante)::int AS "estudiantesEvaluados",
             round(avg(porcentaje), 2) AS "promedioPorcentaje", max(fecha_finalizacion) AS "ultimoIntento"
        FROM intentos`,
  };
}
