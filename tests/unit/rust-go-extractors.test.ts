/**
 * Nexo-Palace — Tests unitarios para extractores Rust y Go (tree-sitter).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findCodePaths, isTestPath } from "../../src/extract-code.ts";
import { createDefaultRegistry, GoExtractor, RustExtractor } from "../../src/extractors/index.ts";

describe("RustExtractor y GoExtractor", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "nxpl-rs-go-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("registra RustExtractor y GoExtractor en createDefaultRegistry()", () => {
    const registry = createDefaultRegistry();
    expect(registry.getExtractorForPath("src/lib.rs")?.name).toBe("rust");
    expect(registry.getExtractorForPath("pkg/server/main.go")?.name).toBe("go");
  });

  it("RustExtractor extrae símbolos, docs, requisitos y dependencias internas", () => {
    const root = makeTempDir();
    const extractor = new RustExtractor();
    const content = `//! Módulo principal del reproductor.
//! Implementa RF-101.

mod commands;
use crate::db::{open_db, Config};
use std::collections::HashMap;

/// Estado global de la app. @implements US-202
pub struct AppState {
    pub ready: bool,
}

pub enum Mode {
    Local,
    Remote,
}

pub trait Runner {
    fn run(&self);
}

impl AppState {
    /// Arranca el reproductor.
    pub fn start(&self) -> bool {
        // Verifica RF-103
        self.ready
    }
}

/// Función libre exportada.
pub fn init_app() -> AppState {
    AppState { ready: true }
}

pub const MAX_RETRIES: usize = 3;
pub type AppResult = Result<(), String>;
`;
    const knownPaths = new Set([
      "src/lib.rs",
      "src/commands.rs",
      "src/db.rs",
    ]);

    const res = extractor.extract(join(root, "src/lib.rs"), content, { root, knownPaths });

    expect(res.relPath).toBe("src/lib.rs");
    expect(res.fileReqIds).toContain("RF-101");
    expect(res.importTargets).toContain("src/commands.rs");
    expect(res.importTargets).toContain("src/db.rs");

    const names = res.symbols.map((s) => `${s.kind}:${s.name}`);
    expect(names).toContain("struct:AppState");
    expect(names).toContain("enum:Mode");
    expect(names).toContain("trait:Runner");
    expect(names).toContain("method:AppState::start");
    expect(names).toContain("function:init_app");
    expect(names).toContain("const:MAX_RETRIES");
    expect(names).toContain("type:AppResult");

    const appState = res.symbols.find((s) => s.name === "AppState");
    expect(appState?.reqIds).toContain("US-202");
    const startMethod = res.symbols.find((s) => s.name === "AppState::start");
    expect(startMethod?.bodyReqIds).toContain("RF-103");
  });

  it("GoExtractor extrae símbolos, receptores, docs, requisitos e imports del módulo", () => {
    const root = makeTempDir();
    writeFileSync(join(root, "go.mod"), "module example.com/demo\n\ngo 1.22\n", "utf8");
    const extractor = new GoExtractor();
    const content = `// Paquete principal del servicio.
// Implementa RF-301.
package server

import (
	"fmt"
	"example.com/demo/pkg/store"
)

// Server encapsula el servidor HTTP. @implements US-302
type Server struct {
	addr string
}

// Store define el almacenamiento.
type Store interface {
	Get(key string) string
}

// Start inicia el servidor.
func (s *Server) Start() error {
	// Cita RF-303
	fmt.Println(s.addr)
	return nil
}

// NewServer crea una instancia.
func NewServer(addr string) *Server {
	return &Server{addr: addr}
}
`;
    const knownPaths = new Set([
      "cmd/server/main.go",
      "pkg/store/store.go",
      "pkg/store/store_test.go",
    ]);

    extractor.init([join(root, "cmd/server/main.go")], { root, knownPaths });
    const res = extractor.extract(join(root, "cmd/server/main.go"), content, { root, knownPaths });

    expect(res.relPath).toBe("cmd/server/main.go");
    expect(res.fileReqIds).toContain("RF-301");
    expect(res.importTargets).toEqual(["pkg/store/store.go"]);

    const names = res.symbols.map((s) => `${s.kind}:${s.name}`);
    expect(names).toContain("struct:Server");
    expect(names).toContain("interface:Store");
    expect(names).toContain("method:(*Server).Start");
    expect(names).toContain("function:NewServer");

    const serverSym = res.symbols.find((s) => s.name === "Server");
    expect(serverSym?.reqIds).toContain("US-302");
    const startSym = res.symbols.find((s) => s.name === "(*Server).Start");
    expect(startSym?.bodyReqIds).toContain("RF-303");
  });

  it("isTestPath y findCodePaths reconocen archivos Rust y Go", () => {
    expect(isTestPath("pkg/store/store_test.go")).toBe(true);
    expect(isTestPath("src/profile.test.rs")).toBe(true);
    expect(isTestPath("src/lib.rs")).toBe(false);
    expect(isTestPath("main.go")).toBe(false);

    const known = new Set(["src/lib.rs", "pkg/store/store.go"]);
    const found = findCodePaths("Ver `src/lib.rs` y `pkg/store/store.go`.", known);
    expect(found).toContain("src/lib.rs");
    expect(found).toContain("pkg/store/store.go");
  });
});
