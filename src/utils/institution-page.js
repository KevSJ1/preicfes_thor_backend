import { z } from 'zod';

const httpUrl = (max) => z.string().trim().url().max(max).refine((value) => /^https?:\/\//i.test(value), 'La URL debe ser http(s)');
export { httpUrl };

export const socialNetworks = ['facebook', 'instagram', 'x', 'youtube', 'tiktok', 'linkedin'];

export const pageSchema = z.object({
  slug: z.string().trim().toLowerCase().min(3).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Solo minúsculas, números y guiones'),
  publica: z.boolean(),
  eslogan: z.string().trim().max(160).nullable(),
  descripcion: z.string().trim().max(4000).nullable(),
  mision: z.string().trim().max(2000).nullable(),
  vision: z.string().trim().max(2000).nullable(),
  sitioWeb: httpUrl(300).nullable(),
  redes: z.object(Object.fromEntries(socialNetworks.map((name) => [name, httpUrl(300).nullable().optional()]))).strict()
    .transform((value) => Object.fromEntries(Object.entries(value).filter(([, url]) => url))),
  bannerUrl: httpUrl(500).nullable(),
  colorPrincipal: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Usa un color hexadecimal #RRGGBB').nullable(),
  mostrarContacto: z.boolean(),
  mostrarEstadisticas: z.boolean(),
  mostrarAreas: z.boolean(),
  logoUrl: httpUrl(500).nullable(),
}).partial().strict().refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo');

/** Convierte un nombre de colegio en un slug válido (sin tildes ni símbolos). */
export function slugify(name) {
  const slug = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 55).replace(/-+$/, '');
  return slug.length >= 3 ? slug : `colegio-${slug}`.replace(/-+$/, '');
}

export const pageColumns = `
  p.slug, p.publica, p.eslogan, p.descripcion, p.mision, p.vision, p.sitio_web AS "sitioWeb", p.redes,
  p.banner_url AS "bannerUrl", p.color_principal AS "colorPrincipal", p.mostrar_contacto AS "mostrarContacto",
  p.mostrar_estadisticas AS "mostrarEstadisticas", p.mostrar_areas AS "mostrarAreas", p.fecha_actualizacion AS "fechaActualizacion"`;
