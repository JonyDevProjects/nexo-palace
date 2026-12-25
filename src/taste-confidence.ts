/**
 * Nexo-Palace Engine — extracción de confianza desde archivos taste.
 *
 * Parsea reglas estructurales de taste.md y extrae valores de `Confidence: 0.XX`
 * para almacenarlos como metadatos del nodo taste y usarlos como peso de ranking
 * en las búsquedas.
 */

/** Expresión regular para extraer Confidence (case-insensitive, whitespace flexible, global). */
const CONFIDENCE_RE = /confidence\s*:\s*(\d+(?:\.\d+)?)/gi;

/**
 * Extrae todos los valores de confianza encontrados en el texto dado.
 * Devuelve un array vacío cuando no hay coincidencias o son malformadas.
 */
export function extractConfidences(text: string): number[] {
  const confidences: number[] = [];

  for (const match of text.matchAll(CONFIDENCE_RE)) {
    // match[0] contiene el texto completo (puede ser "1.0" vs "1") para detectar si era decimal.
    const full = match[0];
    const raw = Number(match[1]);
    if (!isNaN(raw) && raw < 0) continue;

    // Si el match incluye punto decimal, usar valor directo.
    // Si es solo entero y está en [1, 99], interpretarlo como porcentaje (85 → 0.85).
    // Valores > 99 (enteros o decimales) se ignoran (malformato).
    const hasDecimal = full.includes(".");
    let value: number;
    if (hasDecimal) {
      if (raw > 1) continue; // fuera de rango válido
      value = raw;
    } else {
      if (raw === 0) {
        value = 0;
      } else if (raw <= 99) {
        value = raw / 100;
      } else {
        continue; // > 99 sin decimal: mal formato
      }
    }
    confidences.push(Math.min(1, Math.max(0, value)));
  }

  return confidences;
}

/**
 * Calcula la confianza promedio de un conjunto de valores.
 * Retorna null cuando no hay datos.
 */
export function averageConfidence(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return Math.round((sum / values.length) * 1000) / 1000;
}
