import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/**
 * Versión del paquete publicada en `package.json`.
 *
 * Se resuelve en runtime (no como constante generada) para que `serverInfo.version`,
 * la CLI y los tests lean siempre el mismo valor que el manifiesto, sin literales duplicados.
 */
export function readPackageVersion(): string {
  try {
    // Desde `dist/version.js` el manifiesto está un nivel arriba; desde `src/version.ts`
    // (ejecución con --experimental-strip-types) también.
    const pkg = require("../package.json") as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0-unknown";
  } catch {
    // Fallback: nunca debe impedir que el servidor levante.
    return "0.0.0-unknown";
  }
}

export const PACKAGE_VERSION: string = readPackageVersion();
