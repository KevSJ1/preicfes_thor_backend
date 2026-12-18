import { z } from 'zod';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Usa un color hexadecimal #RRGGBB');

export const themeModes = ['CLARO', 'OSCURO', 'SISTEMA'];
export const defaultPreferences = { tema: 'SISTEMA', colorPrincipal: null, colorAcento: null };

// Cada clave enviada con null vuelve a su valor por defecto; las omitidas se conservan.
export const preferencesSchema = z.object({
  tema: z.enum(themeModes).nullable().optional(),
  colorPrincipal: hexColor.nullable().optional(),
  colorAcento: hexColor.nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo');

/** Completa lo guardado en `usuario.preferencias_ui` con los valores por defecto (colores en minúscula). */
export function normalizePreferences(stored) {
  const value = stored && typeof stored === 'object' ? stored : {};
  return {
    tema: themeModes.includes(value.tema) ? value.tema : defaultPreferences.tema,
    colorPrincipal: typeof value.colorPrincipal === 'string' ? value.colorPrincipal.toLowerCase() : null,
    colorAcento: typeof value.colorAcento === 'string' ? value.colorAcento.toLowerCase() : null,
  };
}

/** Aplica un cambio parcial sobre lo guardado y devuelve el objeto a persistir. */
export function mergePreferences(stored, changes) {
  const merged = { ...normalizePreferences(stored) };
  for (const [key, value] of Object.entries(changes)) {
    merged[key] = value === null ? defaultPreferences[key] : (typeof value === 'string' && key !== 'tema' ? value.toLowerCase() : value);
  }
  return merged;
}
