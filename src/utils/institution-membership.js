import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './http.js';
import { audit } from './audit.js';

// Colegio comodín (SQL/migrations/003): aloja a los usuarios hasta que un administrador les asigna un colegio real.
export const PLACEHOLDER_INSTITUTION_ID = '00000000-0000-4000-8000-000000000001';

export function assertNotPlaceholder(institutionId) {
  if (institutionId === PLACEHOLDER_INSTITUTION_ID) {
    throw new HttpError(409, 'COLEGIO POR ASIGNAR es un colegio de sistema y no admite esta operación', 'PROTECTED_INSTITUTION');
  }
}

/** Retira la vinculación activa del usuario con el colegio comodín (al asignarle un colegio real). */
export async function leavePlaceholder(client, userId) {
  await client.query(
    `UPDATE usuario_institucion SET estado = 'RETIRADA', fecha_desvinculacion = COALESCE(fecha_desvinculacion, CURRENT_TIMESTAMP)
      WHERE id_usuario = $1 AND id_institucion = $2 AND estado = 'ACTIVA'`,
    [userId, PLACEHOLDER_INSTITUTION_ID],
  );
}

/** Vincula al usuario al colegio comodín si no tiene ninguna vinculación activa. `roleCode` es su rol global. */
export async function ensureMembership(client, userId, roleCode) {
  if (roleCode === 'ADMINISTRADOR' || !roleCode) return;
  const active = await client.query(`SELECT 1 FROM usuario_institucion WHERE id_usuario = $1 AND estado = 'ACTIVA'`, [userId]);
  if (active.rowCount) return;
  await client.query(
    `INSERT INTO usuario_institucion (id_usuario_institucion, id_institucion, id_usuario, id_rol_institucional)
     SELECT $1, $2, $3, id_rol FROM rol WHERE codigo = $4
     ON CONFLICT (id_institucion, id_usuario) DO UPDATE SET estado = 'ACTIVA', fecha_desvinculacion = NULL,
       id_rol_institucional = EXCLUDED.id_rol_institucional`,
    [randomUUID(), PLACEHOLDER_INSTITUTION_ID, userId, roleCode],
  );
}

// Código aleatorio legible (sin caracteres ambiguos), igual que el de las invitaciones de aula.
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const generateInvitationCode = () => [...randomBytes(10)].map((byte) => alphabet[byte % alphabet.length]).join('');

/**
 * Vincula a un estudiante a un colegio. Un estudiante solo puede estar activo en un colegio, y quien fue
 * retirado o desactivado solo lo reactiva un coordinador o un administrador (no un enlace de invitación).
 * Debe llamarse dentro de una transacción.
 */
export async function enrollStudent(client, institutionId, userId, { reactivate = false } = {}) {
  const memberships = await client.query(
    'SELECT id_usuario_institucion, id_institucion, estado FROM usuario_institucion WHERE id_usuario = $1',
    [userId],
  );
  const active = memberships.rows.find((row) => row.estado === 'ACTIVA' && row.id_institucion !== PLACEHOLDER_INSTITUTION_ID);
  if (active) {
    throw active.id_institucion === institutionId
      ? new HttpError(409, 'El estudiante ya pertenece a este colegio', 'ALREADY_MEMBER')
      : new HttpError(409, 'El estudiante ya pertenece a otro colegio', 'ALREADY_IN_OTHER_INSTITUTION');
  }
  await leavePlaceholder(client, userId);
  const previous = memberships.rows.find((row) => row.id_institucion === institutionId);
  if (previous && !reactivate) {
    throw new HttpError(409, 'Fuiste retirado de este colegio; pide al coordinador que te reactive', 'MEMBERSHIP_INACTIVE');
  }
  const roleId = (await client.query(`SELECT id_rol FROM rol WHERE codigo = 'ESTUDIANTE'`)).rows[0].id_rol;
  const id = previous?.id_usuario_institucion ?? randomUUID();
  if (previous) {
    await client.query(
      `UPDATE usuario_institucion SET estado = 'ACTIVA', fecha_desvinculacion = NULL, id_rol_institucional = $2
        WHERE id_usuario_institucion = $1`,
      [id, roleId],
    );
  } else {
    await client.query(
      `INSERT INTO usuario_institucion (id_usuario_institucion, id_institucion, id_usuario, id_rol_institucional)
       VALUES ($1, $2, $3, $4)`,
      [id, institutionId, userId, roleId],
    );
  }
  return id;
}

/** Canjea un código de invitación de colegio y vincula al estudiante. Debe llamarse dentro de una transacción. */
export async function redeemInstitutionInvitation(client, req, code, userId) {
  const found = await client.query(
    `SELECT iv.id_invitacion, iv.id_institucion, iv.activa, iv.usos_maximos, iv.usos_realizados,
            (iv.fecha_expiracion IS NOT NULL AND iv.fecha_expiracion <= CURRENT_TIMESTAMP) AS vencida,
            i.estado AS estado_institucion, i.nombre
       FROM invitacion_institucion iv JOIN institucion i ON i.id_institucion = iv.id_institucion
      WHERE iv.codigo = upper($1) FOR UPDATE OF iv`,
    [code],
  );
  const invitation = found.rows[0];
  if (!invitation || !invitation.activa || invitation.vencida || invitation.estado_institucion !== 'ACTIVA'
      || (invitation.usos_maximos !== null && invitation.usos_realizados >= invitation.usos_maximos)) {
    throw new HttpError(400, 'La invitación no es válida, está vencida o agotó sus usos', 'INVITATION_INVALID');
  }
  const memberId = await enrollStudent(client, invitation.id_institucion, userId);
  await client.query('UPDATE invitacion_institucion SET usos_realizados = usos_realizados + 1 WHERE id_invitacion = $1', [invitation.id_invitacion]);
  await audit(client, req, { entidad: 'usuario_institucion', entidadId: memberId, accion: 'VINCULAR_POR_INVITACION', institucionId: invitation.id_institucion, despues: { usuarioId: userId, invitacionId: invitation.id_invitacion } });
  return { institucionId: invitation.id_institucion, institucion: invitation.nombre };
}
