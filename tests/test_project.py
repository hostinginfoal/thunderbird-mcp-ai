"""Suite de verificación del addon Infoal MCP AI: empaquetado XPI, análisis estático JS/CSP y pruebas MCP Streamable HTTP."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "tools"))

import build_xpi  # noqa: E402
import mock_mcp_server  # noqa: E402


def check_js_delimiters(source: str, filename: str) -> None:
    """Comprueba paréntesis, llaves y corchetes balanceados ignorando cadenas, plantillas y comentarios."""
    pairs = {"(": ")", "{": "}", "[": "]"}
    closing = {")": "(", "}": "{", "]": "["}
    stack: list[tuple[str, int]] = []

    i = 0
    n = len(source)
    line = 1
    in_line_comment = False
    in_block_comment = False
    quote: str | None = None
    template_expr_depth = 0

    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        if ch == "\n":
            line += 1
            in_line_comment = False
            i += 1
            continue

        if in_line_comment:
            i += 1
            continue

        if in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 2
            else:
                i += 1
            continue

        if quote is not None:
            if ch == "\\":
                i += 2
                continue
            if quote == "`" and ch == "$" and nxt == "{":
                stack.append(("{", line))
                template_expr_depth += 1
                quote = None
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue

        if ch == "/" and nxt == "/":
            in_line_comment = True
            i += 2
            continue
        if ch == "/" and nxt == "*":
            in_block_comment = True
            i += 2
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            continue

        # Saltar literales regex simples /.../flags tras operadores comunes
        if ch == "/" and nxt not in ("/", "*"):
            prev_idx = i - 1
            while prev_idx >= 0 and source[prev_idx] in " \t\r\n":
                prev_idx -= 1
            prev_ch = source[prev_idx] if prev_idx >= 0 else ""
            if prev_ch in ("", "(", "=", ":", ",", "[", "!", "&", "|", "?", ";", "{", "}"):
                j = i + 1
                escaped = False
                in_class = False
                found_end = False
                while j < n and source[j] != "\n":
                    rc = source[j]
                    if escaped:
                        escaped = False
                    elif rc == "\\":
                        escaped = True
                    elif rc == "[":
                        in_class = True
                    elif rc == "]" and in_class:
                        in_class = False
                    elif rc == "/" and not in_class:
                        found_end = True
                        break
                    j += 1
                if found_end:
                    i = j + 1
                    continue

        if ch in pairs:
            stack.append((ch, line))
        elif ch in closing:
            if not stack or stack[-1][0] != closing[ch]:
                raise AssertionError(
                    f"Delimitador '{ch}' sin apertura en {filename}:{line}"
                )
            open_ch, _ = stack.pop()
            if open_ch == "{" and template_expr_depth > 0:
                template_expr_depth -= 1
                quote = "`"
        i += 1

    if stack:
        ch, open_line = stack[-1]
        raise AssertionError(f"Delimitador '{ch}' sin cerrar en {filename}:{open_line}")


def http_call(
    url: str,
    method: str = "POST",
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], str]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        try:
            resp_headers = {k.lower(): v for k, v in err.headers.items()}
            return err.code, resp_headers, err.read().decode("utf-8")
        finally:
            err.close()


class InfoalMcpAddonTests(unittest.TestCase):
    def test_build_xpi_and_contents(self) -> None:
        xpi_path = build_xpi.build_xpi()
        self.assertTrue(xpi_path.is_file())
        self.assertGreater(xpi_path.stat().st_size, 5000)

        with zipfile.ZipFile(xpi_path, "r") as zf:
            names = set(zf.namelist())
            for name in names:
                self.assertNotIn("\\", name)
            expected = {
                "manifest.json",
                "icons/icon.svg",
                "src/background.js",
                "src/lib/config.js",
                "src/lib/mcp-client.js",
                "src/lib/llm-providers.js",
                "src/lib/email-thread.js",
                "src/lib/session-store.js",
                "src/lib/agent.js",
                "src/options/options.html",
                "src/options/options.css",
                "src/options/options.js",
                "src/popup/popup.css",
                "src/popup/main.html",
                "src/popup/main.js",
                "src/popup/reply.html",
                "src/popup/reply.js",
                "src/popup/compose.html",
                "src/popup/compose.js",
            }
            self.assertTrue(expected.issubset(names), f"Faltan archivos en XPI: {expected - names}")

            manifest_data = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertEqual(
                manifest_data["browser_specific_settings"]["gecko"]["update_url"],
                "https://hostinginfoal.github.io/thunderbird-mcp-ai/updates.json",
            )

    def test_generate_updates_json_and_site(self) -> None:
        manifest = build_xpi.validate_manifest(ROOT_DIR / "extension")
        xpi_path = build_xpi.build_xpi()
        xpi_hash = build_xpi.compute_sha256(xpi_path)
        self.assertEqual(len(xpi_hash), 64)

        updates = build_xpi.generate_updates_manifest(
            manifest,
            xpi_hash=xpi_hash,
            repo="hostinginfoal/thunderbird-mcp-ai",
        )
        entry = updates["addons"]["infoal-mcp-ai@infoal.com"]["updates"][0]
        self.assertEqual(entry["version"], manifest["version"])
        self.assertEqual(
            entry["update_link"],
            f"https://github.com/hostinginfoal/thunderbird-mcp-ai/releases/download/v{manifest['version']}/infoal-mcp-ai.xpi",
        )
        self.assertEqual(entry["update_hash"], f"sha256:{xpi_hash}")
        self.assertEqual(
            entry["applications"]["gecko"]["strict_min_version"],
            manifest["browser_specific_settings"]["gecko"]["strict_min_version"],
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            site_dir = Path(tmpdir) / "site"
            build_xpi.write_pages_site(
                site_dir,
                manifest=manifest,
                updates_data=updates,
                xpi_hash=xpi_hash,
                repo="hostinginfoal/thunderbird-mcp-ai",
            )
            self.assertTrue((site_dir / "updates.json").is_file())
            self.assertTrue((site_dir / "index.html").is_file())
            html_content = (site_dir / "index.html").read_text(encoding="utf-8")
            self.assertIn(manifest["version"], html_content)
            self.assertIn(xpi_hash, html_content)

            rerender_dir = Path(tmpdir) / "site_from_json"
            build_xpi.render_site_from_updates_json(
                site_dir / "updates.json",
                site_dir=rerender_dir,
                repo="hostinginfoal/thunderbird-mcp-ai",
            )
            self.assertTrue((rerender_dir / "updates.json").is_file())
            self.assertTrue((rerender_dir / "index.html").is_file())
            self.assertIn(xpi_hash, (rerender_dir / "index.html").read_text(encoding="utf-8"))

        with self.assertRaises(ValueError):
            build_xpi.generate_updates_manifest(manifest, xpi_hash=xpi_hash, tag="v9.9.9")

    def test_static_js_checks(self) -> None:
        ext_dir = ROOT_DIR / "extension"
        js_files = sorted(ext_dir.rglob("*.js"))
        self.assertGreaterEqual(len(js_files), 10)
        for js_file in js_files:
            content = js_file.read_text(encoding="utf-8")
            check_js_delimiters(content, str(js_file.relative_to(ROOT_DIR)))
            self.assertNotIn("TU_TOKEN_INTERNO", content)
            self.assertNotIn("FIXME", content)

        llm_src = (ext_dir / "src/lib/llm-providers.js").read_text(encoding="utf-8")
        self.assertIn("anthropic-dangerous-direct-browser-access", llm_src)
        self.assertIn("thoughtSignature", llm_src)

        bg_src = (ext_dir / "src/background.js").read_text(encoding="utf-8")
        self.assertIn("getDisplayedMessages", bg_src)

    def test_mock_mcp_streamable_http_json_and_sse(self) -> None:
        token = "secreto-infoal-123"
        with tempfile.TemporaryDirectory() as tmpdir:
            kb_path = Path(tmpdir) / "kb.json"
            server = mock_mcp_server.create_server(
                host="127.0.0.1",
                port=0,
                store_path=kb_path,
                token=token,
                default_sse=False,
            )
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{port}/mcp"

            try:
                # 1. Sin token debe responder 401
                status, _, _ = http_call(
                    base_url,
                    body={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
                    headers={"Content-Type": "application/json"},
                )
                self.assertEqual(status, 401)

                # 2. Initialize con Bearer token
                auth_headers = {
                    "Content-Type": "application/json",
                    "Accept": "application/json, text/event-stream",
                    "Authorization": f"Bearer {token}",
                }
                status, headers, raw = http_call(
                    base_url,
                    body={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "protocolVersion": "2025-03-26",
                            "capabilities": {},
                            "clientInfo": {"name": "test", "version": "1.0"},
                        },
                    },
                    headers=auth_headers,
                )
                self.assertEqual(status, 200)
                session_id = headers.get("mcp-session-id")
                self.assertTrue(session_id)
                init_json = json.loads(raw)
                self.assertEqual(init_json["result"]["serverInfo"]["name"], "Infoal Mock MCP")

                # 3. notifications/initialized -> 202
                session_headers = {**auth_headers, "Mcp-Session-Id": session_id}
                status, _, _ = http_call(
                    base_url,
                    body={"jsonrpc": "2.0", "method": "notifications/initialized"},
                    headers=session_headers,
                )
                self.assertEqual(status, 202)

                # 4. tools/list
                status, _, raw = http_call(
                    base_url,
                    body={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                    headers=session_headers,
                )
                self.assertEqual(status, 200)
                tools = json.loads(raw)["result"]["tools"]
                tool_names = {t["name"] for t in tools}
                self.assertEqual(
                    tool_names,
                    {
                        "buscar_conocimiento",
                        "guardar_conocimiento",
                        "actualizar_conocimiento",
                        "listar_conocimiento",
                    },
                )

                # 5. Guardar corrección y buscarla
                status, _, raw = http_call(
                    base_url,
                    body={
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "guardar_conocimiento",
                            "arguments": {
                                "titulo": "Nuevo precio mantenimiento",
                                "contenido": "El mantenimiento mensual pasa a 120 EUR/mes.",
                                "categoria": "correcciones",
                            },
                        },
                    },
                    headers=session_headers,
                )
                self.assertEqual(status, 200)
                self.assertFalse(json.loads(raw)["result"]["isError"])

                # 6. Buscar en modo SSE (?mode=sse)
                status, headers, raw = http_call(
                    f"{base_url}?mode=sse",
                    body={
                        "jsonrpc": "2.0",
                        "id": 4,
                        "method": "tools/call",
                        "params": {
                            "name": "buscar_conocimiento",
                            "arguments": {"consulta": "120"},
                        },
                    },
                    headers=session_headers,
                )
                self.assertEqual(status, 200)
                self.assertIn("text/event-stream", headers.get("content-type", ""))
                data_lines = [
                    line[5:].strip()
                    for line in raw.splitlines()
                    if line.startswith("data:")
                ]
                self.assertEqual(len(data_lines), 1)
                sse_payload = json.loads(data_lines[0])
                text_out = sse_payload["result"]["content"][0]["text"]
                self.assertIn("120 EUR/mes", text_out)

                # 7. DELETE session -> 204
                status, _, _ = http_call(
                    base_url,
                    method="DELETE",
                    body=None,
                    headers=session_headers,
                )
                self.assertEqual(status, 204)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
