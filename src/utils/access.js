import { HttpError } from './http.js';

/** El administrador gestiona cualquier colegio; el gestor, solo aquel cuya vinculación verificó `X-Institution-Id`. */
export function assertCanManageInstitution(user, institutionId) {
  const isAdmin = user.rol === 'ADMINISTRADOR';
  const isManager = user.rolInstitucional === 'GESTOR_INSTITUCIONAL' && user.idInstitucion === institutionId;
  if (!isAdmin && !isManager) throw new HttpError(403, 'No puedes acceder a la gestión de esta institución', 'FORBIDDEN');
}
