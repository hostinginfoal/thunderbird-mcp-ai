"""Valida la extensión Thunderbird MV3, la empaqueta en dist/infoal-mcp-ai.xpi
y opcionalmente genera updates.json + página de descarga para GitHub Pages.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT_DIR / "extension"
DIST_DIR = ROOT_DIR / "dist"
OUT_XPI = DIST_DIR / "infoal-mcp-ai.xpi"
DEFAULT_REPO = "hostinginfoal/thunderbird-mcp-ai"

IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]""",
    re.MULTILINE,
)
INLINE_SCRIPT_RE = re.compile(r"<script(?![^>]*\bsrc\s*=)[^>]*>", re.IGNORECASE)
INLINE_HANDLER_RE = re.compile(r"\bon[a-z]+\s*=", re.IGNORECASE)


def validate_manifest(ext_dir: Path) -> dict:
    manifest_path = ext_dir / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Falta {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("manifest_version") != 3:
        raise ValueError("manifest_version debe ser 3")
    if not manifest.get("name") or not manifest.get("version"):
        raise ValueError("manifest.json debe incluir name y version")

    gecko_id = manifest.get("browser_specific_settings", {}).get("gecko", {}).get("id")
    if not gecko_id:
        raise ValueError("Falta browser_specific_settings.gecko.id en manifest.json")

    referenced_paths: list[str] = []
    bg = manifest.get("background", {})
    if bg.get("type") != "module":
        raise ValueError("background.type debe ser 'module'")
    referenced_paths.extend(bg.get("scripts", []))

    if "options_ui" in manifest and manifest["options_ui"].get("page"):
        referenced_paths.append(manifest["options_ui"]["page"])

    referenced_paths.extend(manifest.get("icons", {}).values())

    for action_key in ("action", "message_display_action", "compose_action"):
        action = manifest.get(action_key, {})
        if action.get("default_popup"):
            referenced_paths.append(action["default_popup"])
        if action.get("default_icon"):
            if isinstance(action["default_icon"], str):
                referenced_paths.append(action["default_icon"])
            elif isinstance(action["default_icon"], dict):
                referenced_paths.extend(action["default_icon"].values())

    for rel in referenced_paths:
        target = (ext_dir / rel).resolve()
        if not target.is_file():
            raise FileNotFoundError(f"Ruta referenciada en manifest.json no existe: {rel}")

    return manifest


def validate_js_imports(ext_dir: Path) -> int:
    js_files = sorted(ext_dir.rglob("*.js"))
    for js_file in js_files:
        text = js_file.read_text(encoding="utf-8")
        for match in IMPORT_RE.finditer(text):
            rel_import = match.group(1)
            resolved = (js_file.parent / rel_import).resolve()
            if not resolved.is_file():
                raise FileNotFoundError(
                    f"Importación rota en {js_file.relative_to(ext_dir)}: {rel_import}"
                )
    return len(js_files)


def validate_html_csp(ext_dir: Path) -> int:
    html_files = sorted(ext_dir.rglob("*.html"))
    for html_file in html_files:
        text = html_file.read_text(encoding="utf-8")
        if INLINE_SCRIPT_RE.search(text):
            raise ValueError(f"<script> inline prohibido por CSP MV3 en {html_file}")
        if INLINE_HANDLER_RE.search(text):
            raise ValueError(f"Manejador on*= inline prohibido por CSP MV3 en {html_file}")
    return len(html_files)


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def generate_updates_manifest(
    manifest: dict,
    xpi_hash: str,
    repo: str = DEFAULT_REPO,
    tag: str | None = None,
) -> dict:
    gecko = manifest["browser_specific_settings"]["gecko"]
    addon_id = gecko["id"]
    version = str(manifest["version"])
    strict_min = str(gecko.get("strict_min_version", "128.0"))

    if tag:
        clean_tag_ver = tag[1:] if tag.startswith("v") else tag
        if clean_tag_ver != version:
            raise ValueError(
                f"El tag '{tag}' no coincide con la versión '{version}' de manifest.json."
            )

    release_tag = tag or f"v{version}"
    return {
        "addons": {
            addon_id: {
                "updates": [
                    {
                        "version": version,
                        "update_link": f"https://github.com/{repo}/releases/download/{release_tag}/infoal-mcp-ai.xpi",
                        "update_hash": f"sha256:{xpi_hash}",
                        "applications": {
                            "gecko": {
                                "strict_min_version": strict_min,
                            }
                        },
                    }
                ]
            }
        }
    }


def write_pages_site(
    site_dir: Path,
    manifest: dict,
    updates_data: dict,
    xpi_hash: str,
    repo: str = DEFAULT_REPO,
) -> None:
    site_dir.mkdir(parents=True, exist_ok=True)
    (site_dir / "updates.json").write_text(
        json.dumps(updates_data, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    version = html.escape(str(manifest["version"]))
    escaped_hash = html.escape(xpi_hash)
    escaped_repo = html.escape(repo)
    download_url = f"https://github.com/{escaped_repo}/releases/latest/download/infoal-mcp-ai.xpi"
    repo_url = f"https://github.com/{escaped_repo}"

    index_html = f"""<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Infoal MCP AI — Add-on para Thunderbird</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; margin: 0; padding: 32px 16px; }}
    .card {{ max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 14px; padding: 28px; box-shadow: 0 8px 24px rgba(15,23,42,.06); }}
    h1 {{ margin-top: 0; font-size: 24px; }}
    .badge {{ display: inline-block; background: #dbeafe; color: #1e40af; padding: 4px 10px; border-radius: 999px; font-weight: 600; font-size: 13px; }}
    .btn {{ display: inline-block; margin: 18px 0; background: #2563eb; color: #fff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 10px; }}
    .btn:hover {{ background: #1d4ed8; }}
    ol {{ padding-left: 20px; line-height: 1.7; }}
    code {{ background: #f8fafc; padding: 2px 6px; border-radius: 6px; font-size: 12px; word-break: break-all; }}
    .muted {{ color: #475569; font-size: 13px; }}
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Versión {version} · Thunderbird 128+</span>
    <h1>Infoal MCP AI para Thunderbird</h1>
    <p>Asistente de correo conectado directamente a tu servidor MCP y a Claude, Gemini u OpenAI. Las actualizaciones futuras se instalan automáticamente en Thunderbird.</p>
    <a class="btn" href="{download_url}">Descargar infoal-mcp-ai.xpi (v{version})</a>
    <h2>Cómo instalarlo en 3 pasos</h2>
    <ol>
      <li>Descarga el archivo <code>infoal-mcp-ai.xpi</code> pulsando el botón superior.</li>
      <li>En Thunderbird, abre <strong>Herramientas → Complementos y temas</strong>, pulsa el icono de engranaje y elige <strong>Instalar complemento desde archivo...</strong>.</li>
      <li>Selecciona el archivo <code>.xpi</code> descargado y configura la URL de tu MCP y tu API Key de IA.</li>
    </ol>
    <p class="muted">SHA-256: <code>{escaped_hash}</code></p>
    <p class="muted">Repositorio: <a href="{repo_url}">{repo_url}</a> · Manifiesto de actualización: <a href="updates.json">updates.json</a></p>
  </main>
</body>
</html>
"""
    (site_dir / "index.html").write_text(index_html, encoding="utf-8")


def build_xpi(ext_dir: Path = EXT_DIR, out_xpi: Path = OUT_XPI) -> Path:
    validate_manifest(ext_dir)
    js_count = validate_js_imports(ext_dir)
    html_count = validate_html_csp(ext_dir)

    out_xpi.parent.mkdir(parents=True, exist_ok=True)
    if out_xpi.exists():
        out_xpi.unlink()

    files = sorted(p for p in ext_dir.rglob("*") if p.is_file())
    with zipfile.ZipFile(out_xpi, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in files:
            arcname = file_path.relative_to(ext_dir).as_posix()
            zf.write(file_path, arcname)

    xpi_hash = compute_sha256(out_xpi)
    print(
        f"[OK] Validados manifest.json, {js_count} módulos JS y {html_count} HTML CSP-safe."
    )
    print(f"[OK] Paquete XPI generado: {out_xpi} ({len(files)} archivos).")
    print(f"[OK] SHA-256: {xpi_hash}")
    return out_xpi


def render_site_from_updates_json(
    updates_json_path: Path,
    site_dir: Path,
    repo: str = DEFAULT_REPO,
) -> None:
    updates_data = json.loads(updates_json_path.read_text(encoding="utf-8"))
    addons = updates_data.get("addons", {})
    if not addons:
        raise ValueError(f"El archivo {updates_json_path} no contiene 'addons'.")

    first_addon = next(iter(addons.values()))
    updates_list = first_addon.get("updates", [])
    if not updates_list:
        raise ValueError(f"El archivo {updates_json_path} no contiene entradas en 'updates'.")

    latest = updates_list[0]
    version = str(latest["version"])
    raw_hash = str(latest.get("update_hash", ""))
    xpi_hash = raw_hash.split(":", 1)[1] if ":" in raw_hash else raw_hash

    write_pages_site(
        site_dir,
        manifest={"version": version},
        updates_data=updates_data,
        xpi_hash=xpi_hash,
        repo=repo,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Empaqueta Infoal MCP AI (.xpi) para Thunderbird.")
    parser.add_argument("--repo", default=DEFAULT_REPO, help="Repositorio GitHub (owner/repo)")
    parser.add_argument("--tag", default=None, help="Tag de release (ej. v1.0.4)")
    parser.add_argument("--updates-json", type=Path, default=None, help="Ruta donde guardar updates.json")
    parser.add_argument("--from-updates-json", type=Path, default=None, help="Genera el sitio Pages desde un updates.json existente")
    parser.add_argument("--site-dir", type=Path, default=None, help="Carpeta para generar updates.json + index.html")
    args = parser.parse_args()

    if args.from_updates_json:
        target_site = args.site_dir or (ROOT_DIR / "site")
        render_site_from_updates_json(
            args.from_updates_json,
            site_dir=target_site,
            repo=args.repo,
        )
        print(f"[OK] Sitio de GitHub Pages generado desde {args.from_updates_json} en: {target_site}")
        return

    manifest = validate_manifest(EXT_DIR)
    out_xpi = build_xpi(EXT_DIR, OUT_XPI)
    xpi_hash = compute_sha256(out_xpi)

    if args.updates_json or args.site_dir:
        updates_data = generate_updates_manifest(
            manifest,
            xpi_hash=xpi_hash,
            repo=args.repo,
            tag=args.tag,
        )
        if args.updates_json:
            args.updates_json.parent.mkdir(parents=True, exist_ok=True)
            args.updates_json.write_text(
                json.dumps(updates_data, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            print(f"[OK] Generado updates.json: {args.updates_json}")
        if args.site_dir:
            write_pages_site(
                args.site_dir,
                manifest=manifest,
                updates_data=updates_data,
                xpi_hash=xpi_hash,
                repo=args.repo,
            )
            print(f"[OK] Sitio de GitHub Pages generado en: {args.site_dir}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
