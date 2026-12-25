import { describe, expect, it } from "vitest";
import { extractTasteRules } from "../../src/taste-confidence.ts";

describe("extractTasteRules", () => {
  it("parsea reglas simples con Confidence:", () => {
    const text = [
      "# Taste Preferences",
      "",
      "- Use TypeScript. Confidence: 0.90",
      "- Use object params. Confidence: 0.85",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(2);
    expect(rules[0].index).toBe(0);
    expect(rules[0].headerPath).toBe("Taste Preferences");
    expect(rules[0].content).toBe("Use TypeScript. Confidence: 0.90");
    expect(rules[0].confidence).toBeCloseTo(0.9);

    expect(rules[1].index).toBe(1);
    expect(rules[1].content).toBe("Use object params. Confidence: 0.85");
    expect(rules[1].confidence).toBeCloseTo(0.85);
  });

  it("maneja múltiples secciones con encabezados anidados", () => {
    const text = [
      "# Taste Preferences",
      "",
      "## Coding Style",
      "- Use TypeScript. Confidence: 0.90",
      "- Use const instead of let. Confidence: 0.80",
      "",
      "## Testing",
      "- Run tests before commit. Confidence: 0.95",
      "- Use Vitest framework.",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(4);
    expect(rules[0].headerPath).toBe("Taste Preferences > Coding Style");
    expect(rules[1].headerPath).toBe("Taste Preferences > Coding Style");
    expect(rules[2].headerPath).toBe("Taste Preferences > Testing");
    expect(rules[3].headerPath).toBe("Taste Preferences > Testing");

    // Regla sin Confidence debe tener null.
    expect(rules[3].confidence).toBeNull();

    // Regla con Confidence numérico entero → convertido.
    expect(rules[2].confidence).toBeCloseTo(0.95);
  });

  it("acumula líneas de continuación indentada", () => {
    const text = [
      "# Taste",
      "",
      "- Always run tests. Confidence: 0.95",
      "  Include integration tests for API endpoints.",
      "- Use linting. Confidence: 0.70",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(2);
    expect(rules[0].content).toContain("Always run tests. Confidence: 0.95");
    expect(rules[0].content).toContain(
      "Include integration tests for API endpoints.",
    );
    expect(rules[0].confidence).toBeCloseTo(0.95);

    expect(rules[1].content).toBe("Use linting. Confidence: 0.70");
    expect(rules[1].confidence).toBeCloseTo(0.7);
  });

  it("maneja bullets '*' y numeración 'N.'", () => {
    const text = [
      "# Rules",
      "",
      "* Rule one. Confidence: 0.50",
      "* Rule two. Confidence: 0.60",
      "1. First numbered. Confidence: 0.70",
      "2. Second numbered.",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(4);
    expect(rules[0].content).toBe("Rule one. Confidence: 0.50");
    expect(rules[1].content).toBe("Rule two. Confidence: 0.60");
    expect(rules[2].content).toBe("First numbered. Confidence: 0.70");
    expect(rules[3].content).toBe("Second numbered.");
    expect(rules[3].confidence).toBeNull();
  });

  it("filas con múltiples Confidences usa averageConfidence", () => {
    const text = [
      "# Taste",
      "",
      "- Do X. Confidence: 0.80 and Confidence: 0.60",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(1);
    expect(rules[0].confidence).toBeCloseTo(0.7);
  });

  it("devuelve array vacío para archivos con solo encabezados y texto", () => {
    const text = [
      "# CONTRIBUTING",
      "",
      "Please read the guidelines before submitting a PR.",
      "We follow conventional commits.",
    ].join("\n");

    const rules = extractTasteRules(text);
    expect(rules).toHaveLength(0);
  });

  it("devuelve array vacío cuando no hay reglas ni contenido", () => {
    const rules = extractTasteRules("");
    expect(rules).toHaveLength(0);
  });

  it("maneja encabezados profundos ### y ####", () => {
    const text = [
      "# Taste",
      "",
      "## Style",
      "",
      "### Subsection",
      "- Deep rule. Confidence: 0.99",
      "",
      "#### Deeper Section",
      "- Deepest rule. Confidence: 0.10",
    ].join("\n");

    const rules = extractTasteRules(text);

    expect(rules).toHaveLength(2);
    expect(rules[0].headerPath).toBe("Taste > Style > Subsection");
    expect(rules[1].headerPath).toBe("Taste > Style > Subsection > Deeper Section");
  });

  it("reglas con título limpio sin bullets", () => {
    const text = [
      "# Rules",
      "",
      "- Very long rule title that might exceed the 120 character limit used elsewhere in the system when extracting titles from taste rules. Confidence: 0.50",
    ].join("\n");

    const rules = extractTasteRules(text);
    expect(rules[0].content).toBe(
      "Very long rule title that might exceed the 120 character limit used elsewhere in the system when extracting titles from taste rules. Confidence: 0.50",
    );
  });
});
