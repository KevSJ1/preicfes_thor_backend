import { Router } from 'express';
import { query, transaction } from '../db/pool.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { assertCanManageInstitution } from '../utils/access.js';
import { audit } from '../utils/audit.js';
import { assertNotPlaceholder } from '../utils/institution-membership.js';
import { pageColumns, pageSchema, slugify } from '../utils/institution-page.js';
import { asyncHandler, HttpError, requireUuidParams, sendData } from '../utils/http.js';

/*
 * Configuración de la página interna/pública del colegio. Solo el gestor institucional de ese colegio (o un administrador)
 * puede verla y cambiarla. La página pública (sin sesión) se sirve en GET /public/colegios/:slug (routes/public.js).
 */
const router = Router();
requireUuidParams(router, 'id');
const staff = [authenticate, authorize('ADMINISTRADOR', 'GESTOR_INSTITUCIONAL')];

const institutionPart = `i.id_institucion AS "institucionId", i.nombre, i.nit, i.correo, i.telefono, i.direccion, i.ciudad,
  i.logo_url AS "logoUrl", i.estado`;

async function loadPage(client, id) {
  const result = await client.query(
    `SELECT ${institutionPart}, ${pageColumns}
       FROM institucion i LEFT JOIN institucion_pagina p ON p.id_institucion = i.id_institucion
      WHERE i.id_institucion = $1`, [id]);
  return result.rows[0];
}

function present(row) {
  const { slug, ...rest } = row;
  const configured = slug !== null;
  return {
    ...rest,
    configurada: configured,
    slug,
    publica: row.publica ?? false,
    redes: row.redes ?? {},
    mostrarContacto: row.mostrarContacto ?? true,
    mostrarEstadisticas: row.mostrarEstadisticas ?? true,
    mostrarAreas: row.mostrarAreas ?? true,
    rutaPublica: configured && row.publica ? `/colegio/${slug}` : null,
  };
}

async function uniqueSlug(client, wanted) {
  for (let n = 1; n < 100; n += 1) {
    const candidate = n === 1 ? wanted : `${wanted.slice(0, 56)}-${n}`;
    if (!(await client.query('SELECT 1 FROM institucion_pagina WHERE slug = $1', [candidate])).rowCount) return candidate;
  }
  throw new HttpError(409, 'No se pudo generar un slug único; envía uno', 'SLUG_TAKEN');
}

router.get('/:id/page', ...staff, asyncHandler(async (req, res) => {
  assertCanManageInstitution(req.user, req.params.id);
  assertNotPlaceholder(req.params.id);
  const row = await loadPage({ query }, req.params.id);
  if (!row) throw new HttpError(404, 'Institución no encontrada', 'NOT_FOUND');
  const view = present(row);
  // Si aún no hay configuración, propone un slug (sin guardarlo) para que el formulario lo muestre.
  if (!view.configurada) view.slugSugerido = slugify(row.nombre);
  sendData(res, view);
}));

router.patch('/:id/page', ...staff, asyncHandler(async (req, res) => {
  assertCanManageInstitution(req.user, req.params.id);
  assertNotPlaceholder(req.params.id);
  const parsed = pageSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, 'Configuración de página inválida', 'VALIDATION_ERROR', parsed.error.flatten());
  const { logoUrl, ...page } = parsed.data;

  const saved = await transaction(async (client) => {
    const before = await client.query('SELECT nombre FROM institucion WHERE id_institucion = $1 FOR UPDATE', [req.params.id]);
    if (!before.rowCount) throw new HttpError(404, 'Institución no encontrada', 'NOT_FOUND');
    const previous = present(await loadPage(client, req.params.id));
    if (!previous.configurada) {
      const slug = page.slug ?? await uniqueSlug(client, slugify(before.rows[0].nombre));
      try {
        await client.query('INSERT INTO institucion_pagina (id_institucion, slug) VALUES ($1, $2)', [req.params.id, slug]);
      } catch (error) {
        if (error.code === '23505') throw new HttpError(409, 'Ese slug ya lo usa otro colegio', 'SLUG_TAKEN');
        throw error;
      }
    }
    const columnOf = {
      slug: 'slug', publica: 'publica', eslogan: 'eslogan', descripcion: 'descripcion', mision: 'mision', vision: 'vision',
      sitioWeb: 'sitio_web', redes: 'redes', bannerUrl: 'banner_url', colorPrincipal: 'color_principal',
      mostrarContacto: 'mostrar_contacto', mostrarEstadisticas: 'mostrar_estadisticas', mostrarAreas: 'mostrar_areas',
    };
    const params = [req.params.id];
    const sets = Object.entries(page).map(([field, value]) => {
      params.push(field === 'redes' ? JSON.stringify(value) : (field === 'colorPrincipal' && value ? value.toLowerCase() : value));
      return `${columnOf[field]} = $${params.length}`;
    });
    try {
      await client.query(`UPDATE institucion_pagina SET ${[...sets, 'fecha_actualizacion = CURRENT_TIMESTAMP'].join(', ')} WHERE id_institucion = $1`, params);
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, 'Ese slug ya lo usa otro colegio', 'SLUG_TAKEN');
      throw error;
    }
    if ('logoUrl' in parsed.data) {
      await client.query('UPDATE institucion SET logo_url = $2, fecha_actualizacion = CURRENT_TIMESTAMP WHERE id_institucion = $1', [req.params.id, logoUrl]);
    }
    const after = present(await loadPage(client, req.params.id));
    await audit(client, req, { entidad: 'institucion_pagina', entidadId: req.params.id, accion: previous.configurada ? 'ACTUALIZAR' : 'CREAR', institucionId: req.params.id, antes: previous.configurada ? previous : null, despues: after });
    return after;
  });
  sendData(res, saved);
}));

export default router;
