// Utils de formateo de fechas - P3-a: Centralizar toLocaleString()
// Standarización basada en LegalAgreementManager.tsx formatAgreementDate
// Usado por: admin components, user interfaces, roleplay studio

/** Locale default: español (Dominicana). Zona: America/Santo_Domingo. */
export const DEFAULT_LOCALE = 'es-DO';
export const DEFAULT_TIMEZONE = 'America/Santo_Domingo';

/**
 * Formatea una fecha consistente en toda la aplicación.
 * - Evita errores de timezone del cliente
 * - Proporciona fallback para fechas inválidas
 * - Mantiene consistencia visual en todos los reports y UIs
 *
 * @param date - Date object, timestamp string, or ISO string
 * @param locale - Override locale (default: 'es-DO')
 * @param timezone - Override timezone (default: 'America/Santo_Domingo')
 * @returns String formateado o 'Fecha inválida' si el parámetro es inválido
 */
export function formatDate(
  date: Date | string | number | null | undefined,
  locale: string = DEFAULT_LOCALE,
  timezone: string = DEFAULT_TIMEZONE
): string {
  if (!date) return 'Fecha inválida';

  const dateObj = date instanceof Date ? date : new Date(date);

  // Validar que la fecha sea válida (evita NaT que toLocaleString() silencioso)
  if (isNaN(dateObj.getTime())) return 'Fecha inválida';

  return dateObj.toLocaleString(locale, { timeZone: timezone });
}

/**
 * Alias para consistencia en imports
 * @deprecated Usa formatDate en su lugar
 */
export const formatagreementDate = formatDate;

/**
 * Formatea solo la parte de fecha (sin hora)
 * @deprecated Usa formatDate con opciones específicas en su lugar
 */
export function formatDateOnly(date: Date | string | number | null | undefined): string {
  if (!date) return 'Fecha inválida';
  const dateObj = date instanceof Date ? date : new Date(date);
  if (isNaN(dateObj.getTime())) return 'Fecha inválida';
  return dateObj.toLocaleDateString(DEFAULT_LOCALE, { timeZone: DEFAULT_TIMEZONE, year: 'numeric', month: 'long', day: 'numeric' });
}

/**
 * Formatea solo la hora
 * @deprecated Usa formatDate con opciones específicas en su lugar
 */
export function formatTimeOnly(date: Date | string | number | null | undefined): string {
  if (!date) return 'N/A';
  const dateObj = date instanceof Date ? date : new Date(date);
  if (isNaN(dateObj.getTime())) return 'N/A';
  return dateObj.toLocaleTimeString(DEFAULT_LOCALE, { timeZone: DEFAULT_TIMEZONE });
}

export default formatDate;