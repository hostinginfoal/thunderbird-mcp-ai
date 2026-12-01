"""Valida la extensión Thunderbird MV3, la empaqueta en dist/infoal-mcp-ai.xpi
y opcionalmente genera updates.json + página de descarga para GitHub Pages.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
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

    logo_src = ROOT_DIR / "assets" / "logo.png"
    if logo_src.is_file():
        shutil.copy2(logo_src, site_dir / "logo.png")
    icon_src = EXT_DIR / "icons" / "icon.svg"
    if icon_src.is_file():
        shutil.copy2(icon_src, site_dir / "icon.svg")

    version = html.escape(str(manifest["version"]))
    escaped_hash = html.escape(xpi_hash)
    escaped_repo = html.escape(repo)
    download_url = f"https://github.com/{escaped_repo}/releases/latest/download/infoal-mcp-ai.xpi"
    repo_url = f"https://github.com/{escaped_repo}"
    blog_url = "https://hosting.infoal.com/blog/inteligencia-artificial/plugin-ia-thunderbird-responder-correos-imap-claude-gemini-chatgpt-mcp"

    index_html = f"""<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Infoal MCP AI para Thunderbird — Infoal Cloud &amp; Hosting</title>
  <link rel="icon" href="icon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=Sora:wght@600;700;800&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: "Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #334155;
      background: #ffffff;
      line-height: 1.7;
    }}
    h1, h2, h3 {{
      font-family: "Sora", "Manrope", sans-serif;
      color: #0f172a;
      margin-top: 0;
    }}
    /* Sticky Infoal Navbar */
    .navbar {{
      position: sticky;
      top: 0;
      z-index: 100;
      background: #ffffff;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.05);
      border-bottom: 1px solid #f1f5f9;
    }}
    .navbar-inner {{
      max-width: 1200px;
      margin: 0 auto;
      padding: 0 24px;
      height: 84px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }}
    .brand-link {{
      display: inline-flex;
      align-items: center;
      text-decoration: none;
    }}
    .brand-logo {{
      height: 44px;
      width: auto;
      display: block;
    }}
    .nav-links {{
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }}
    .nav-pill {{
      height: 38px;
      padding: 0 16px;
      border-radius: 999px;
      background: #ffffff;
      border: 1.5px solid #e2e8f0;
      color: #1e293b;
      font-size: 13.5px;
      font-weight: 700;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      transition: all 0.2s ease;
    }}
    .nav-pill:hover {{
      border-color: #3569b2;
      color: #3569b2;
      background: #f8fafc;
      transform: translateY(-1px);
    }}
    .nav-pill.active {{
      background: #eff6ff;
      border-color: #3569b2;
      color: #1e40af;
    }}
    /* Infoal Hero Banner */
    .hero {{
      background: radial-gradient(circle at 22% 30%, #356689 0%, #1a364a 68%, #112534 100%);
      color: #ffffff;
      padding: 72px 24px 78px;
      position: relative;
      overflow: hidden;
    }}
    .hero::after {{
      content: "";
      position: absolute;
      right: -120px;
      top: -120px;
      width: 460px;
      height: 460px;
      background: radial-gradient(circle, rgba(27, 198, 203, 0.18) 0%, transparent 70%);
      pointer-events: none;
    }}
    .hero-inner {{
      max-width: 1200px;
      margin: 0 auto;
      position: relative;
      z-index: 1;
    }}
    .badge-chip {{
      display: inline-block;
      background: #4285f4;
      color: #ffffff;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 1.4px;
      text-transform: uppercase;
      padding: 5px 14px;
      border-radius: 999px;
      margin-bottom: 18px;
    }}
    .hero h1 {{
      color: #ffffff;
      font-size: clamp(28px, 3.6vw, 46px);
      line-height: 1.22;
      margin-bottom: 18px;
      max-width: 780px;
    }}
    .hero-lead {{
      font-size: clamp(16px, 1.35vw, 19px);
      line-height: 1.65;
      color: rgba(255, 255, 255, 0.9);
      max-width: 700px;
      margin: 0 0 24px;
    }}
    .hero-meta {{
      display: flex;
      flex-wrap: wrap;
      gap: 12px 20px;
      margin-bottom: 30px;
      font-size: 14px;
      color: rgba(255, 255, 255, 0.85);
      font-weight: 600;
    }}
    .hero-meta span::before {{
      content: "✓ ";
      color: #38bdf8;
      font-weight: 800;
    }}
    .cta-row {{
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      align-items: center;
    }}
    .btn-primary {{
      display: inline-flex;
      align-items: center;
      gap: 10px;
      background: linear-gradient(90deg, #2563eb 0%, #0284c7 100%);
      color: #ffffff;
      text-decoration: none;
      font-weight: 800;
      font-size: 16px;
      padding: 15px 28px;
      border-radius: 999px;
      box-shadow: 0 10px 25px rgba(2, 132, 199, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.2);
      transition: transform 0.18s ease, filter 0.18s ease;
    }}
    .btn-primary:hover {{
      transform: translateY(-2px);
      filter: brightness(1.07);
    }}
    .btn-outline {{
      display: inline-flex;
      align-items: center;
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
      text-decoration: none;
      font-weight: 700;
      font-size: 14.5px;
      padding: 14px 22px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.28);
      transition: background 0.2s ease;
    }}
    .btn-outline:hover {{
      background: rgba(255, 255, 255, 0.2);
    }}
    /* Body Section */
    .main-section {{
      max-width: 1200px;
      margin: 0 auto;
      padding: 48px 24px 72px;
    }}
    .crumbs {{
      font-size: 14px;
      color: #64748b;
      margin-bottom: 30px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }}
    .crumbs a {{
      color: #4285f4;
      text-decoration: none;
      font-weight: 600;
    }}
    .crumbs a:hover {{ text-decoration: underline; }}
    .crumbs .cur {{ color: #1e293b; font-weight: 700; }}
    .steps-box {{
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-left: 4px solid #4285f4;
      border-radius: 12px;
      padding: 28px 32px;
      margin-bottom: 42px;
      box-shadow: 0 4px 15px rgba(0, 0, 0, 0.02);
    }}
    .steps-box h2 {{
      font-size: 22px;
      margin-bottom: 16px;
    }}
    .steps-box ol {{
      margin: 0;
      padding-left: 22px;
      font-size: 16px;
      color: #334155;
    }}
    .steps-box li {{
      margin-bottom: 12px;
    }}
    .steps-box li:last-child {{ margin-bottom: 0; }}
    code {{
      background: #e2e8f0;
      color: #0f172a;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 13.5px;
      word-break: break-all;
    }}
    .features-grid {{
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
      gap: 24px;
      margin-bottom: 42px;
    }}
    .feature-card {{
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-bottom: 4px solid #3569b2;
      border-radius: 12px;
      padding: 26px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.05);
    }}
    .feature-card h3 {{
      font-size: 18px;
      margin-bottom: 10px;
    }}
    .feature-card p {{
      margin: 0;
      font-size: 15px;
      color: #475569;
    }}
    .tech-details {{
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 14px 20px;
      font-size: 14px;
      color: #475569;
    }}
    .tech-details summary {{
      font-weight: 700;
      color: #1e293b;
      cursor: pointer;
    }}
    .tech-details p {{
      margin: 10px 0 0;
    }}
    .tech-details a {{
      color: #2563eb;
      text-decoration: none;
      font-weight: 600;
    }}
    .footer {{
      border-top: 1px solid #e2e8f0;
      background: #f8fafc;
      padding: 32px 24px;
    }}
    .footer-inner {{
      max-width: 1200px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      font-size: 14px;
      color: #64748b;
    }}
    .footer-inner a {{
      color: #3569b2;
      text-decoration: none;
      font-weight: 600;
    }}
    @media (max-width: 640px) {{
      .navbar-inner {{ height: auto; padding: 14px 18px; flex-direction: column; align-items: flex-start; }}
      .brand-logo {{ height: 36px; }}
      .hero {{ padding: 48px 18px 56px; }}
      .steps-box {{ padding: 20px; }}
    }}
  </style>
</head>
<body>
  <header class="navbar">
    <div class="navbar-inner">
      <a class="brand-link" href="https://hosting.infoal.com">
        <img class="brand-logo" src="logo.png" alt="Infoal Cloud &amp; Hosting">
      </a>
      <nav class="nav-links">
        <a class="nav-pill active" href="./">Thunderbird</a>
        <a class="nav-pill" href="../outlook-mcp-ai/">Outlook</a>
        <a class="nav-pill" href="{blog_url}">Guía en el Blog</a>
        <a class="nav-pill" href="https://hosting.infoal.com">Infoal Hosting</a>
      </nav>
    </div>
  </header>

  <section class="hero">
    <div class="hero-inner">
      <span class="badge-chip">Complemento Oficial · Versión {version}</span>
      <h1>Infoal MCP AI para Mozilla Thunderbird</h1>
      <p class="hero-lead">
        Conecta tu correo IMAP en Thunderbird directamente con el servidor MCP de tu empresa y con Claude, Gemini u OpenAI para redactar borradores precisos y aprender de cada corrección.
      </p>
      <div class="hero-meta">
        <span>Thunderbird 128 o superior</span>
        <span>Cuentas IMAP / POP3</span>
        <span>Claude · Gemini · OpenAI</span>
        <span>Actualización automática</span>
      </div>
      <div class="cta-row">
        <a class="btn-primary" href="{download_url}">Descargar para Thunderbird (v{version})</a>
        <a class="btn-outline" href="../outlook-mcp-ai/">¿Usas Microsoft Outlook? Ver versión Outlook →</a>
      </div>
    </div>
  </section>

  <main class="main-section">
    <div class="crumbs">
      <a href="https://hosting.infoal.com">Infoal</a>
      <span>›</span>
      <a href="{blog_url}">Inteligencia Artificial</a>
      <span>›</span>
      <span class="cur">Complemento para Thunderbird</span>
    </div>

    <div class="steps-box">
      <h2>Cómo instalarlo en Thunderbird en 3 pasos</h2>
      <ol>
        <li>Descarga el paquete <code>infoal-mcp-ai.xpi</code> pulsando el botón <strong>Descargar para Thunderbird</strong> de arriba.</li>
        <li>En Thunderbird, abre el menú <strong>Herramientas → Complementos y temas</strong> (<code>Ctrl + Shift + A</code>), pulsa el icono de <strong>engranaje</strong> arriba a la derecha y selecciona <strong>Instalar complemento desde archivo...</strong>.</li>
        <li>Elige el archivo <code>infoal-mcp-ai.xpi</code> descargado: se abrirá la pestaña de configuración para indicar la URL de tu servidor MCP, tu API Key de IA y elegir tu modelo por defecto. Las futuras actualizaciones se instalarán solas.</li>
      </ol>
    </div>

    <div class="features-grid">
      <article class="feature-card">
        <h3>Conocimiento MCP en tiempo real</h3>
        <p>Antes de redactar cada respuesta, el asistente consulta las herramientas de tu servidor MCP (precios, procedimientos, clientes e historial del hilo) sin inventar datos.</p>
      </article>
      <article class="feature-card">
        <h3>Claude, Gemini y OpenAI</h3>
        <p>Descarga en directo los modelos disponibles en tu API Key y cambia de modelo al instante desde el propio desplegable al responder o corregir un correo.</p>
      </article>
      <article class="feature-card">
        <h3>Aprende de tus correcciones</h3>
        <p>Desde la ventana de redacción puedes pedir ajustes en lenguaje natural: el complemento reescribe el borrador respetando tu firma y guarda la regla aprendida en el MCP.</p>
      </article>
    </div>

    <details class="tech-details">
      <summary>Información técnica y suma de verificación (SHA-256)</summary>
      <p>Versión publicada: <strong>{version}</strong> · SHA-256: <code>{escaped_hash}</code></p>
      <p>Repositorio público: <a href="{repo_url}">{repo_url}</a> · Manifiesto de auto-actualización: <a href="updates.json">updates.json</a></p>
    </details>
  </main>

  <footer class="footer">
    <div class="footer-inner">
      <span>© Infoal Cloud &amp; Hosting · Soluciones de Hosting, Cloud e Inteligencia Artificial</span>
      <span><a href="https://hosting.infoal.com">hosting.infoal.com</a> · <a href="{blog_url}">Documentación</a></span>
    </div>
  </footer>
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
