/**
 * Nexo-Palace Engine — Extractor de código Rust mediante tree-sitter.
 *
 * Analiza archivos `.rs` para extraer:
 *   - Símbolos: funciones (`function_item`), structs, enums, traits, métodos dentro de `impl`,
 *     constantes (`const_item`) y alias de tipo (`type_item`);
 *   - Documentación: comentarios de módulo `//!` y comentarios doc `///` contiguos;
 *   - Identificadores de requisitos citados en comentarios;
 *   - Dependencias reales (`mod foo;`, `use crate::...;`, `use super::...;`, `use self::...;`).
 */
import { dirname, join, normalize, relative } from "node:path";
import Parser from "tree-sitter";
// @ts-ignore - tree-sitter-rust no provee tipos nativos
import Rust from "tree-sitter-rust";
import { projectRoot } from "../config.ts";
import { extractRequirementIds } from "../markdown.ts";
import type {
  ExtractedFile,
  ExtractedSymbol,
  ExtractorContext,
  LanguageExtractor,
} from "./types.ts";

/** Normaliza rutas relativas al formato POSIX (`/`). */
function toPosix(p: string): string {
  return normalize(p).replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Extrae el comentario de cabecera del módulo (`//!` o bloque doc interior). */
function extractModuleHeader(root: Parser.SyntaxNode): { headerDoc: string; fileReqIds: string[] } {
  const lines: string[] = [];
  for (const child of root.children) {
    if (child.type === "line_comment" && child.text.startsWith("//!")) {
      lines.push(child.text.slice(3).trim());
    } else if (child.type === "block_comment" && child.text.startsWith("/*!")) {
      lines.push(
        child.text
          .replace(/^\/\*!/, "")
          .replace(/\*\/$/, "")
          .replace(/^\s*\*\s?/gm, "")
          .trim(),
      );
    } else if (child.type === "line_comment" || child.type === "attribute_item" || child.type === "inner_attribute_item") {
      // Permitir comentarios iniciales o atributos internos entre docs del módulo
      if (child.type === "line_comment" && lines.length === 0) {
        lines.push(child.text.replace(/^\/\/\/?\s?/, "").trim());
      }
      continue;
    } else {
      break;
    }
  }
  const headerDoc = lines.join("\n").trim();
  return {
    headerDoc,
    fileReqIds: extractRequirementIds(headerDoc),
  };
}

/** Extrae comentarios doc (`///` o `//`) contiguos previos a un nodo AST. */
function extractLeadingDoc(
  node: Parser.SyntaxNode,
  siblings: Parser.SyntaxNode[],
  index: number,
): string {
  const lines: string[] = [];
  let prevIdx = index - 1;
  let expectedRow = node.startPosition.row - 1;

  while (prevIdx >= 0) {
    const prev = siblings[prevIdx];
    const prevEndRow = prev.text.endsWith("\n") ? prev.endPosition.row - 1 : prev.endPosition.row;
    if (prev.type === "attribute_item" && prevEndRow === expectedRow) {
      expectedRow = prev.startPosition.row - 1;
      prevIdx--;
      continue;
    }
    if (prev.type === "line_comment" && prevEndRow === expectedRow) {
      const raw = prev.text.trim();
      if (!raw.startsWith("//!")) {
        lines.unshift(raw.replace(/^\/\/\/?\s?/, "").trim());
      }
      expectedRow = prev.startPosition.row - 1;
      prevIdx--;
      continue;
    }
    if (prev.type === "block_comment" && prevEndRow === expectedRow) {
      lines.unshift(
        prev.text
          .replace(/^\/\*\*?/, "")
          .replace(/\*\/$/, "")
          .replace(/^\s*\*\s?/gm, "")
          .trim(),
      );
      expectedRow = prev.startPosition.row - 1;
      prevIdx--;
      continue;
    }
    break;
  }

  return lines.join("\n").trim();
}

/** Devuelve la firma de una declaración truncando el cuerpo `{ ... }`. */
function extractSignature(text: string): string {
  const braceIdx = text.indexOf("{");
  const base = braceIdx !== -1 ? text.slice(0, braceIdx) : text.split("\n")[0];
  return base.replace(/\s+/g, " ").trim().slice(0, 220);
}

/** Encuentra el directorio raíz del crate (`.../src`) para un archivo `.rs`. */
function findCrateSrcDir(relPath: string): string {
  const posix = toPosix(relPath);
  const srcIdx = posix.lastIndexOf("/src/");
  if (srcIdx !== -1) return posix.slice(0, srcIdx + 4);
  if (posix.startsWith("src/")) return "src";
  return dirname(posix);
}

/** Intenta resolver una ruta relativa de módulo Rust contra `knownPaths`. */
function resolveRustModulePath(baseDir: string, segments: string[], knownPaths: Set<string>): string | null {
  if (segments.length === 0) return null;
  // Intentar el path completo y también el prefijo sin el último segmento (p. ej. `use crate::foo::Bar;`)
  for (let len = segments.length; len >= 1; len--) {
    const joined = toPosix(join(baseDir, ...segments.slice(0, len)));
    const fileCandidate = `${joined}.rs`;
    if (knownPaths.has(fileCandidate)) return fileCandidate;
    const modCandidate = `${joined}/mod.rs`;
    if (knownPaths.has(modCandidate)) return modCandidate;
  }
  return null;
}

/** Recolecta rutas de `use` (soportando `use crate::a::{b, c};`). */
function expandUseTree(node: Parser.SyntaxNode, prefix: string[] = []): string[][] {
  if (node.type === "identifier" || node.type === "crate" || node.type === "super" || node.type === "self") {
    return [[...prefix, node.text]];
  }
  if (node.type === "scoped_identifier") {
    const pathNode = node.childForFieldName("path");
    const nameNode = node.childForFieldName("name");
    const nextPrefix = pathNode ? expandUseTree(pathNode, prefix)[0] ?? prefix : prefix;
    return nameNode ? [[...nextPrefix, nameNode.text]] : [nextPrefix];
  }
  if (node.type === "use_as_clause") {
    const pathNode = node.childForFieldName("path");
    return pathNode ? expandUseTree(pathNode, prefix) : [];
  }
  if (node.type === "scoped_use_list") {
    const pathNode = node.childForFieldName("path");
    const listNode = node.childForFieldName("list");
    const nextPrefix = pathNode ? expandUseTree(pathNode, prefix)[0] ?? prefix : prefix;
    if (!listNode) return [];
    const results: string[][] = [];
    for (const child of listNode.namedChildren) {
      results.push(...expandUseTree(child, nextPrefix));
    }
    return results;
  }
  if (node.type === "use_list") {
    const results: string[][] = [];
    for (const child of node.namedChildren) {
      results.push(...expandUseTree(child, prefix));
    }
    return results;
  }
  if (node.type === "use_wildcard") {
    const pathNode = node.childForFieldName("path");
    return pathNode ? expandUseTree(pathNode, prefix) : [];
  }
  return [];
}

/** Extrae el nombre de tipo de un bloque `impl Foo` o `impl Trait for Foo`. */
function extractImplTypeName(node: Parser.SyntaxNode): string | null {
  const typeNode = node.childForFieldName("type");
  if (!typeNode) return null;
  const raw = typeNode.text.replace(/<[^>]*>/g, "").trim();
  return raw || null;
}

/** Extractor de código Rust basado en `tree-sitter-rust`. */
export class RustExtractor implements LanguageExtractor {
  readonly name = "rust";
  readonly extensions = [".rs"] as const;
  private parser: Parser;

  constructor() {
    this.parser = new Parser();
    this.parser.setLanguage(Rust as unknown as Parser.Language);
  }

  extract(filePath: string, fileContent: string, context: ExtractorContext): ExtractedFile {
    const rootDir = context.root || projectRoot();
    const relPath = toPosix(relative(rootDir, filePath));
    const tree = this.parser.parse(fileContent);
    const { headerDoc, fileReqIds } = extractModuleHeader(tree.rootNode);

    const symbols: ExtractedSymbol[] = [];
    const importTargets = new Set<string>();
    const currentDir = dirname(relPath);
    const crateSrcDir = findCrateSrcDir(relPath);

    const visitItems = (siblings: Parser.SyntaxNode[], implTarget: string | null): void => {
      for (let i = 0; i < siblings.length; i++) {
        const node = siblings[i];

        if (node.type === "mod_item") {
          const nameNode = node.childForFieldName("name");
          const bodyNode = node.childForFieldName("body");
          if (!bodyNode && nameNode) {
            const modName = nameNode.text;
            const resolved =
              resolveRustModulePath(currentDir, [modName], context.knownPaths) ??
              (relPath.endsWith("/lib.rs") || relPath.endsWith("/main.rs")
                ? resolveRustModulePath(crateSrcDir, [modName], context.knownPaths)
                : null);
            if (resolved && resolved !== relPath) importTargets.add(resolved);
          } else if (bodyNode) {
            visitItems(bodyNode.namedChildren, implTarget);
          }
          continue;
        }

        if (node.type === "use_declaration") {
          const arg = node.childForFieldName("argument");
          if (arg) {
            for (const pathSegs of expandUseTree(arg)) {
              if (pathSegs.length < 2) continue;
              const head = pathSegs[0];
              const rest = pathSegs.slice(1);
              let resolved: string | null = null;
              if (head === "crate") {
                resolved = resolveRustModulePath(crateSrcDir, rest, context.knownPaths);
              } else if (head === "self") {
                resolved = resolveRustModulePath(currentDir, rest, context.knownPaths);
              } else if (head === "super") {
                resolved = resolveRustModulePath(dirname(currentDir), rest, context.knownPaths);
              }
              if (resolved && resolved !== relPath) importTargets.add(resolved);
            }
          }
          continue;
        }

        if (node.type === "impl_item") {
          const targetName = extractImplTypeName(node);
          const bodyNode = node.childForFieldName("body");
          if (bodyNode) {
            visitItems(bodyNode.namedChildren, targetName);
          }
          continue;
        }

        let kind: string | null = null;
        if (node.type === "function_item") kind = implTarget ? "method" : "function";
        else if (node.type === "struct_item") kind = "struct";
        else if (node.type === "enum_item") kind = "enum";
        else if (node.type === "trait_item") kind = "trait";
        else if (node.type === "const_item") kind = "const";
        else if (node.type === "type_item") kind = "type";

        if (!kind) continue;

        const nameNode = node.childForFieldName("name");
        const rawName = nameNode?.text;
        if (!rawName) continue;

        const doc = extractLeadingDoc(node, siblings, i);
        const symbolName = implTarget && kind === "method" ? `${implTarget}::${rawName}` : rawName;
        const bodyReqIds = extractRequirementIds(node.text);

        symbols.push({
          name: symbolName,
          kind,
          signature: extractSignature(node.text),
          doc,
          reqIds: extractRequirementIds(doc),
          bodyReqIds,
          line: node.startPosition.row + 1,
        });
      }
    };

    visitItems(tree.rootNode.children, null);

    return {
      relPath,
      headerComment: headerDoc,
      fileReqIds,
      symbols,
      importTargets: Array.from(importTargets),
    };
  }
}
