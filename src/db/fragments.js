/**
 * Columnas SQL con el contenido de una pregunta tal como lo ve quien la responde: opciones, estímulo y recursos.
 * Nunca incluye la clave de respuesta. Requiere `vp` (version_pregunta) en el FROM.
 */
export const studentQuestionContent = `
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', op.id_opcion, 'letra', op.letra, 'contenido', op.contenido,
              'recursos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', rm.id_recurso, 'tipo', rm.tipo, 'url', rm.url,
                            'textoAlternativo', rm.texto_alternativo) ORDER BY orc.orden)
                           FROM opcion_recurso orc JOIN recurso_multimedia rm ON rm.id_recurso = orc.id_recurso
                          WHERE orc.id_opcion = op.id_opcion), '[]'::jsonb)) ORDER BY op.orden)
             FROM opcion_respuesta op WHERE op.id_conjunto_opciones = vp.id_conjunto_opciones), '[]'::jsonb) AS opciones,
  (SELECT jsonb_build_object('id', ve.id_version_estimulo, 'titulo', ve.titulo, 'contenido', ve.contenido,
            'recursos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', rm.id_recurso, 'tipo', rm.tipo, 'url', rm.url,
                          'textoAlternativo', rm.texto_alternativo) ORDER BY ver.orden)
                         FROM version_estimulo_recurso ver JOIN recurso_multimedia rm ON rm.id_recurso = ver.id_recurso
                        WHERE ver.id_version_estimulo = ve.id_version_estimulo), '[]'::jsonb))
     FROM version_estimulo ve WHERE ve.id_version_estimulo = vp.id_version_estimulo) AS estimulo,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', rm.id_recurso, 'tipo', rm.tipo, 'url', rm.url,
              'textoAlternativo', rm.texto_alternativo) ORDER BY vpr.orden)
             FROM version_pregunta_recurso vpr JOIN recurso_multimedia rm ON rm.id_recurso = vpr.id_recurso
            WHERE vpr.id_version_pregunta = vp.id_version_pregunta), '[]'::jsonb) AS recursos`;

/** Subconsulta con los colegios donde el usuario (parámetro SQL `userParam`) tiene una vinculación activa. */
export const memberInstitutions = (userParam) =>
  `(SELECT ui.id_institucion FROM usuario_institucion ui WHERE ui.id_usuario = ${userParam} AND ui.estado = 'ACTIVA')`;

/**
 * Condición SQL: el cuestionario `c` es visible para el usuario.
 * - El administrador lo ve todo, y cada quien ve lo que creó.
 * - El coordinador (`managedParam` = su colegio, o NULL) ve todo lo de su colegio, también los borradores.
 * - Los demás ven los publicados de su colegio y los globales que el administrador habilitó para su colegio.
 *   Quien no pertenece a ningún colegio conserva el acceso a los globales publicados.
 */
export function visibleQuestionnaire(c, userParam, roleParam, managedParam) {
  return `(
    ${roleParam} = 'ADMINISTRADOR' OR ${c}.id_creada_por = ${userParam}
    OR (${c}.id_institucion IS NOT NULL AND ${c}.id_institucion = ${managedParam})
    OR (${c}.estado = 'PUBLICADO' AND (
      ${c}.id_institucion IN ${memberInstitutions(userParam)}
      OR (${c}.id_institucion IS NULL AND (
        NOT EXISTS ${memberInstitutions(userParam)}
        OR EXISTS (SELECT 1 FROM institucion_cuestionario ic
                    WHERE ic.id_cuestionario = ${c}.id_cuestionario AND ic.id_institucion IN ${memberInstitutions(userParam)})))))
  )`;
}
