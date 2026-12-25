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

// ============================================================================
// Per-rule confidence parsing
// ============================================================================

/** Regla estructural extraída desde un archivo taste.md. */
export interface TasteRule {
  /** Índice numérico (0-based) de la regla dentro del archivo completo. */
  index: number;
  /** Ruta jerárquica de encabezados hasta esta regla. */
  headerPath: string;
  /** Contenido limpio (sin bullets). Incluye líneas de continuación indentada. */
  content: string;
  /** Confianza individual o `null` si no tiene `Confidence:`. */
  confidence: number | null;
}

/** Detecta un encabezado Markdown y devuelve el nivel (#) + título. */
function parseHeading(line: string): { level: number; title: string } | null {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length, title: match[2].trim() };
}

/** Detecta el inicio de una regla de lista (bullet o numerada). */
function isRuleStart(line: string, minIndent: number): boolean {
  const m = /^(\s*)([-*]|\d+\.)\s/.exec(line);
  if (!m) return false;
  return m[1].length >= minIndent;
}

/**
 * Parsea el Markdown completo y devuelve una lista de reglas estructurales.
 * Cada regla corresponde a una entrada de lista (`- `, `* `, o `N. `) que puede
 * estar acompañada por una línea de `Confidence:` en la misma entrada.
 */
export function extractTasteRules(markdown: string): TasteRule[] {
  const rules: TasteRule[] = [];
  let globalIndex = 0;

  // Stack de niveles/paths para reconstruir la jerarquía.
  type HeadingFrame = { level: number; path: string };
  const frameStack: HeadingFrame[] = [];

  const lines = markdown.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Verificar si es un encabezado.
    const heading = parseHeading(line);
    if (heading) {
      // Eliminar frames de nivel >= al actual (pop hacia arriba).
      while (frameStack.length > 0 && frameStack[frameStack.length - 1].level >= heading.level) {
        frameStack.pop();
      }

      // Construir headerPath: usar el último frame como prefijo SOLO si el nivel
      // es consecutivo (+1 respecto al padre visible). Si se salta un nivel
      // (ej. ## → ####), se resetea el path al título del heading actual.
      let headerPath: string;
      if (frameStack.length === 0) {
        headerPath = heading.title;
      } else {
        const parentLevel = frameStack[frameStack.length - 1].level;
        if (heading.level === parentLevel + 1) {
          // Nivel consecutivo: concatenar con el padre.
          headerPath = `${frameStack[frameStack.length - 1].path} > ${heading.title}`;
        } else {
          // Salto de nivel mayor a 1: resetear al heading actual.
          headerPath = heading.title;
        }
      }
      frameStack.push({ level: heading.level, path: headerPath });
      i++;
      continue;
    }

    // Verificar si es el inicio de una regla de lista.
    const ruleMatch = /^(\s*)([-*]|\d+\.)\s(.*)$/.exec(line);
    if (!ruleMatch) {
      i++;
      continue;
    }

    const baseIndent = ruleMatch[1].length;
    let ruleContent = ruleMatch[3] ?? "";

    // Acumular líneas de continuación indentada.
    // Una línea de continuación es indentada más que el bullet y NO es un nuevo bullet/sublista.
    while (i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      // Si es vacía, la saltamos.
      if (nextLine.trim().length === 0) {
        i++;
        break;
      }
      // Si es un nuevo bullet al mismo o menor nivel, detener acumulación.
      const newBullet = /^(\s{0,4})([-*]|\d+\.)\s/.exec(nextLine);
      if (newBullet && newBullet[1].length <= baseIndent) break;
      // Si tiene la misma o mayor indentación (y no es un bullet), es continuación.
      if (/^\s{2,}/.test(nextLine)) {
        ruleContent += "\n" + nextLine.slice(baseIndent + 2);
        i++;
      } else {
        break;
      }
    }

    const confidences = extractConfidences(ruleContent);
    const confidence = confidences.length > 0 ? averageConfidence(confidences) : null;

    // Determinar headerPath actual (del último frame, o "" si no hay headings).
    const headerPath = frameStack.length > 0
      ? frameStack[frameStack.length - 1].path
      : "";

    rules.push({
      index: globalIndex++,
      headerPath,
      content: ruleContent,
      confidence,
    });

    i++;
  }

  return rules;
}
