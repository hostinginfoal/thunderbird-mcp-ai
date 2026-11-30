# Infoal MCP AI — Add-on para Thunderbird

Complemento (**MailExtension Manifest V3**, compatible con Thunderbird 128+) 100 % autónomo que conecta directamente Thunderbird con **cualquier servidor MCP remoto** (Streamable HTTP, por ejemplo `https://mcp.infoal.com/mcp`) y con **Claude (Anthropic)**, **Gemini (Google)** u **OpenAI (GPT)** sin necesidad de montar ningún servidor puente intermedio.

## Funcionalidades principales

- **Configuración inicial y multi-cliente (`options.html`)**:
  - Se abre automáticamente tras instalar el add-on.
  - Cada cliente puede configurar su propia URL de MCP (ej. `https://mcp.infoal.com/mcp`), autenticación (`Sin autenticación`, `Bearer Token` o `Cabecera HTTP personalizada`) y probar la conexión viendo en directo las herramientas MCP detectadas.
  - Selector de proveedor (**Claude**, **Gemini**, **OpenAI**), modelo predefinido o personalizado y API Keys guardadas de forma independiente por proveedor.
  - Exportación/importación de configuración en JSON para desplegarla fácilmente entre compañeros.
- **Responder con IA (MCP) desde cualquier correo**:
  - Lee el correo abierto y su hilo completo (usando cabeceras `References`/`In-Reply-To` y asunto).
  - Consulta las herramientas de tu MCP para obtener precios, procedimientos, datos del cliente o reglas previas antes de redactar.
  - Si está activado, puede guardar en el MCP datos nuevos relevantes encontrados en el correo.
  - Abre la ventana oficial de respuesta de Thunderbird con el borrador listo para revisar (nunca envía correos automáticamente) y respeta tu firma y el historial citado.
- **Corregir / Reescribir con IA y aprendizaje automático en MCP**:
  - Desde la ventana de redacción, indica cualquier corrección (o usa accesos rápidos como *Más breve*, *Más formal*, etc.).
  - Con la casilla **"Guardar esta corrección automáticamente en el MCP para futuras respuestas"** activa por defecto, la IA guarda primero la regla/dato corregido en el MCP y reescribe el borrador al instante.

---

## Instalación en Thunderbird (Clientes)

- **Página de descarga**: https://hostinginfoal.github.io/thunderbird-mcp-ai/
- **Repositorio**: https://github.com/hostinginfoal/thunderbird-mcp-ai

### Opción 1: Instalar el paquete `.xpi` (recomendado, con auto-actualización)

1. Descarga la última versión desde [GitHub Releases](https://github.com/hostinginfoal/thunderbird-mcp-ai/releases/latest/download/infoal-mcp-ai.xpi) o genérala localmente con:
   ```powershell
   python tools/build_xpi.py
   ```
2. En Thunderbird, abre el menú **Herramientas → Complementos y temas** (o `Ctrl+Shift+A`).
3. Pulsa el icono de engranaje arriba a la derecha → **Instalar complemento desde archivo...**.
4. Selecciona `infoal-mcp-ai.xpi` y acepta los permisos.
5. Se abrirá automáticamente la pestaña de **Configuración** para introducir tu URL MCP y tu API Key de IA.
6. **Actualizaciones automáticas**: Thunderbird consulta `https://hostinginfoal.github.io/thunderbird-mcp-ai/updates.json` automáticamente e instala nuevas versiones conservando toda tu configuración.

### Opción 2: Carga temporal para desarrollo/depuración

1. En Thunderbird, abre **Herramientas → Herramientas de desarrollo → Depurar complementos** (o escribe `about:debugging` en la pestaña de herramientas de desarrollador).
2. Pulsa **Cargar complemento temporal...** y selecciona [extension/manifest.json](extension/manifest.json).

---

## Publicar una nueva versión en GitHub

1. Sube el número de `"version"` en [extension/manifest.json](extension/manifest.json) (por ejemplo, a `"1.0.5"`).
2. Haz commit, crea el tag coincidente y súbelo a GitHub:
   ```powershell
   git add -A
   git commit -m "Release v1.0.5"
   git tag v1.0.5
   git push origin main --tags
   ```
3. El workflow [.github/workflows/release.yml](.github/workflows/release.yml) validará los tests, compilará `infoal-mcp-ai.xpi`, creará el Release en GitHub y actualizará GitHub Pages (`updates.json` e `index.html`) automáticamente.

> **Nota (solo la primera vez):** En GitHub → **Settings → Pages → Build and deployment**, selecciona **Source: GitHub Actions**.

---

## Uso diario

1. **Al leer un correo**: pulsa el botón **Responder con IA (MCP)** en la cabecera del mensaje, añade una indicación opcional si quieres y pulsa **Generar borrador con IA**. Aunque cierres el popup, el proceso continúa en segundo plano y abrirá la ventana de respuesta al terminar.
2. **Al redactar / corregir un borrador**: pulsa el botón **Corregir / Reescribir con IA (MCP)** en la barra superior de la ventana de redacción, escribe tu corrección (ej. *"No damos soporte los sábados, dile que el lunes"*) y pulsa **Corregir y reescribir borrador**. El cambio se guarda en el MCP y el texto se actualiza manteniendo tu firma.

---

## Pruebas locales sin servidor externo

Si quieres probar el flujo completo en local antes de conectarlo a `https://mcp.infoal.com/mcp`:

```powershell
# Arranca un servidor MCP Streamable HTTP local en http://127.0.0.1:8787/mcp
python tools/mock_mcp_server.py --token mi-token-local
```

Y para ejecutar la suite de verificación (empaquetado XPI + análisis estático JS/CSP + pruebas JSON/SSE del MCP):

```powershell
python tests/test_project.py
```
