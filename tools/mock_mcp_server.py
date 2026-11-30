"""Servidor MCP local de pruebas (Streamable HTTP JSON-RPC 2.0 + JSON/SSE).

Permite probar el addon Infoal MCP AI de punta a punta con 4 herramientas
de conocimiento persistidas en un archivo JSON local.
"""

from __future__ import annotations

import argparse
import json
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PROTOCOL_VERSION = "2025-03-26"

TOOLS = [
    {
        "name": "buscar_conocimiento",
        "description": (
            "Busca artículos, precios, procedimientos, datos de clientes o correcciones "
            "previas guardadas en la base de conocimiento."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "consulta": {
                    "type": "string",
                    "description": "Texto o palabras clave a buscar (tema, cliente, precio, regla)."
                },
                "categoria": {
                    "type": "string",
                    "description": "Categoría opcional (soporte, precios, clientes, correcciones)."
                }
            },
            "required": ["consulta"]
        }
    },
    {
        "name": "guardar_conocimiento",
        "description": (
            "Guarda un nuevo dato, procedimiento, decisión o corrección aprendida "
            "para que se utilice automáticamente en futuras respuestas."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "titulo": {
                    "type": "string",
                    "description": "Título breve del conocimiento o regla."
                },
                "contenido": {
                    "type": "string",
                    "description": "Detalle completo de la información o regla a recordar."
                },
                "categoria": {
                    "type": "string",
                    "description": "Categoría (ej. soporte, precios, clientes, correcciones)."
                },
                "etiquetas": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Palabras clave opcionales."
                }
            },
            "required": ["titulo", "contenido"]
        }
    },
    {
        "name": "actualizar_conocimiento",
        "description": (
            "Actualiza una entrada existente del conocimiento por su ID cuando cambian "
            "precios, horarios o reglas."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "ID de la entrada a actualizar."},
                "titulo": {"type": "string", "description": "Nuevo título opcional."},
                "contenido": {"type": "string", "description": "Nuevo contenido actualizado."},
                "categoria": {"type": "string", "description": "Nueva categoría opcional."}
            },
            "required": ["id", "contenido"]
        }
    },
    {
        "name": "listar_conocimiento",
        "description": "Lista todas las entradas guardadas actualmente en el conocimiento.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "categoria": {
                    "type": "string",
                    "description": "Filtrar opcionalmente por categoría."
                }
            }
        }
    }
]

SEED_ENTRIES = [
    {
        "id": "kb-1",
        "titulo": "Horario de soporte técnico",
        "categoria": "soporte",
        "contenido": "El soporte técnico atiende de lunes a viernes de 09:00 a 18:00 (CET). No hay soporte estándar los sábados.",
        "etiquetas": ["horario", "soporte", "sabados"],
        "updatedAt": "2026-01-10T09:00:00Z"
    },
    {
        "id": "kb-2",
        "titulo": "Tarifa migración cPanel",
        "categoria": "precios",
        "contenido": "La migración estándar de cPanel tiene un coste único de 180 EUR + IVA por cuenta, con corte planificado fuera de horario laboral.",
        "etiquetas": ["cpanel", "migracion", "precio"],
        "updatedAt": "2026-01-10T09:00:00Z"
    }
]


class KnowledgeStore:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self._write(SEED_ENTRIES)

    def _read(self) -> list[dict]:
        return json.loads(self.path.read_text(encoding="utf-8"))

    def _write(self, items: list[dict]) -> None:
        self.path.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")

    def search(self, consulta: str, categoria: str = "") -> list[dict]:
        terms = [t.strip().lower() for t in consulta.split() if t.strip()]
        cat = categoria.strip().lower()
        with self._lock:
            items = self._read()
        matches = []
        for item in items:
            if cat and item.get("categoria", "").lower() != cat:
                continue
            haystack = " ".join(
                [
                    item.get("titulo", ""),
                    item.get("contenido", ""),
                    item.get("categoria", ""),
                    " ".join(item.get("etiquetas", [])),
                ]
            ).lower()
            if not terms or any(t in haystack for t in terms):
                matches.append(item)
        return matches

    def add(self, titulo: str, contenido: str, categoria: str = "general", etiquetas: list[str] | None = None) -> dict:
        with self._lock:
            items = self._read()
            new_item = {
                "id": f"kb-{len(items) + 1}-{uuid.uuid4().hex[:4]}",
                "titulo": titulo,
                "categoria": categoria or "general",
                "contenido": contenido,
                "etiquetas": etiquetas or [],
                "updatedAt": datetime.now(timezone.utc).isoformat()
            }
            items.append(new_item)
            self._write(items)
            return new_item

    def update(self, entry_id: str, contenido: str, titulo: str = "", categoria: str = "") -> dict | None:
        with self._lock:
            items = self._read()
            for item in items:
                if item.get("id") == entry_id:
                    item["contenido"] = contenido
                    if titulo:
                        item["titulo"] = titulo
                    if categoria:
                        item["categoria"] = categoria
                    item["updatedAt"] = datetime.now(timezone.utc).isoformat()
                    self._write(items)
                    return item
        return None

    def list_all(self, categoria: str = "") -> list[dict]:
        cat = categoria.strip().lower()
        with self._lock:
            items = self._read()
        if not cat:
            return items
        return [i for i in items if i.get("categoria", "").lower() == cat]


def execute_tool(store: KnowledgeStore, name: str, arguments: dict) -> dict:
    if name == "buscar_conocimiento":
        results = store.search(
            str(arguments.get("consulta", "")),
            str(arguments.get("categoria", "")),
        )
        return {
            "content": [{"type": "text", "text": json.dumps(results, indent=2, ensure_ascii=False)}],
            "isError": False
        }

    if name == "guardar_conocimiento":
        created = store.add(
            titulo=str(arguments.get("titulo", "Nota sin título")),
            contenido=str(arguments.get("contenido", "")),
            categoria=str(arguments.get("categoria", "correcciones")),
            etiquetas=list(arguments.get("etiquetas") or []),
        )
        return {
            "content": [{"type": "text", "text": f"Conocimiento guardado con ID {created['id']}: {created['titulo']}"}],
            "isError": False
        }

    if name == "actualizar_conocimiento":
        updated = store.update(
            entry_id=str(arguments.get("id", "")),
            contenido=str(arguments.get("contenido", "")),
            titulo=str(arguments.get("titulo", "")),
            categoria=str(arguments.get("categoria", "")),
        )
        if not updated:
            return {
                "content": [{"type": "text", "text": f"No existe ninguna entrada con id '{arguments.get('id')}'."}],
                "isError": True
            }
        return {
            "content": [{"type": "text", "text": f"Entrada {updated['id']} actualizada correctamente."}],
            "isError": False
        }

    if name == "listar_conocimiento":
        items = store.list_all(str(arguments.get("categoria", "")))
        return {
            "content": [{"type": "text", "text": json.dumps(items, indent=2, ensure_ascii=False)}],
            "isError": False
        }

    return {
        "content": [{"type": "text", "text": f"Herramienta desconocida: {name}"}],
        "isError": True
    }


def create_server(
    host: str = "127.0.0.1",
    port: int = 8787,
    store_path: Path | None = None,
    token: str = "",
    default_sse: bool = False,
) -> ThreadingHTTPServer:
    kb_path = store_path or (Path(__file__).resolve().parent / ".mock_knowledge.json")
    store = KnowledgeStore(kb_path)
    sessions: set[str] = set()
    sessions_lock = threading.Lock()

    class McpHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

        def _send_cors_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Accept, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version",
            )
            self.send_header("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Expose-Headers", "Mcp-Session-Id")

        def _check_auth(self) -> bool:
            if not token:
                return True
            auth = self.headers.get("Authorization", "")
            x_key = self.headers.get("X-API-Key", "")
            if auth == f"Bearer {token}" or x_key == token:
                return True
            length = int(self.headers.get("Content-Length", "0") or 0)
            if length > 0:
                self.rfile.read(length)
            body = json.dumps({"error": "Unauthorized"}).encode("utf-8")
            self.send_response(401)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return False

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_DELETE(self) -> None:  # noqa: N802
            if not self._check_auth():
                return
            sid = self.headers.get("Mcp-Session-Id", "")
            with sessions_lock:
                sessions.discard(sid)
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path != "/mcp":
                self.send_response(404)
                self._send_cors_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            if not self._check_auth():
                return

            length = int(self.headers.get("Content-Length", "0") or 0)
            raw_body = self.rfile.read(length).decode("utf-8")
            msg = json.loads(raw_body)
            method = msg.get("method", "")
            req_id = msg.get("id")
            params = msg.get("params") or {}

            if method == "notifications/initialized" or req_id is None:
                self.send_response(202)
                self._send_cors_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            session_header = None
            if method == "initialize":
                sid = uuid.uuid4().hex
                with sessions_lock:
                    sessions.add(sid)
                session_header = sid
                result = {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "Infoal Mock MCP", "version": "1.0.0"}
                }
            else:
                sid = self.headers.get("Mcp-Session-Id", "")
                if sid:
                    with sessions_lock:
                        if sid not in sessions:
                            self.send_response(404)
                            self._send_cors_headers()
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return
                if method == "tools/list":
                    result = {"tools": TOOLS}
                elif method == "tools/call":
                    result = execute_tool(
                        store,
                        str(params.get("name", "")),
                        dict(params.get("arguments") or {}),
                    )
                else:
                    rpc_err = {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Method not found: {method}"}
                    }
                    payload = json.dumps(rpc_err).encode("utf-8")
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return

            rpc_ok = {"jsonrpc": "2.0", "id": req_id, "result": result}
            query = parse_qs(parsed.query)
            use_sse = default_sse or query.get("mode", [""])[0] == "sse"

            self.send_response(200)
            self._send_cors_headers()
            if session_header:
                self.send_header("Mcp-Session-Id", session_header)

            if use_sse:
                sse_body = f"event: message\ndata: {json.dumps(rpc_ok, ensure_ascii=False)}\n\n".encode("utf-8")
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Content-Length", str(len(sse_body)))
                self.end_headers()
                self.wfile.write(sse_body)
            else:
                json_body = json.dumps(rpc_ok, ensure_ascii=False).encode("utf-8")
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(json_body)))
                self.end_headers()
                self.wfile.write(json_body)

    return ThreadingHTTPServer((host, port), McpHandler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Servidor MCP local de pruebas para Infoal MCP AI")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--token", default="", help="Token Bearer opcional")
    parser.add_argument("--sse", action="store_true", help="Responder siempre como text/event-stream")
    args = parser.parse_args()

    server = create_server(host=args.host, port=args.port, token=args.token, default_sse=args.sse)
    print(f"Infoal Mock MCP escuchando en http://{args.host}:{args.port}/mcp")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDeteniendo servidor MCP...")
        server.shutdown()


if __name__ == "__main__":
    main()
