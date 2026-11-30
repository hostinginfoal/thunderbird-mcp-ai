# Infoal MCP AI — Add-on para Thunderbird

Complemento para **Mozilla Thunderbird (128+)** que conecta directamente tu cliente de correo con cualquier **servidor MCP remoto** (Streamable HTTP) y con **Claude (Anthropic)**, **Gemini (Google)** u **OpenAI (GPT)**, sin necesidad de instalar servicios intermedios en tu equipo.

## Funcionalidades principales

- **Configuración sencilla y privada**:
  - Se abre automáticamente tras instalar el add-on.
  - Introduce la URL de tu servidor MCP (por ejemplo `https://mcp.tudominio.com/mcp`), elige el tipo de autenticación si la requiere (`Sin autenticación`, `Bearer Token` o `Cabecera HTTP personalizada`) y prueba la conexión viendo en directo las herramientas disponibles.
  - Elige proveedor (**Claude**, **Gemini** u **OpenAI**), carga en vivo los modelos habilitados en tu API Key y selecciona tu modelo por defecto. Las claves se guardan únicamente en local dentro de tu Thunderbird.
  - Permite exportar e importar la configuración en JSON (con o sin claves) para compartir ajustes entre equipos.
- **Responder con IA (MCP) desde cualquier correo**:
  - Analiza el correo abierto y su hilo completo de conversación.
  - Consulta las herramientas de tu MCP (documentación, clientes, precios, procedimientos o aprendizajes previos) antes de redactar.
  - Opcionalmente guarda en el MCP datos nuevos relevantes encontrados en el hilo.
  - Abre la ventana de respuesta de Thunderbird con el borrador listo para revisar (nunca envía correos automáticamente) respetando tu firma y el correo citado.
  - Incluye selector de modelo directamente en el popup para cambiar de modelo al instante cuando lo necesites.
- **Corregir / Reescribir con IA y aprendizaje continuo**:
  - Desde la ventana de redacción, indica cualquier ajuste (o usa sugerencias rápidas como *Más breve*, *Más formal*, *Más cercano* o *Próximos pasos*).
  - Con la casilla **"Guardar esta corrección automáticamente en el MCP para futuras respuestas"** activa por defecto, el asistente registra primero la corrección o regla en el MCP y reescribe el borrador al instante.

---

## Instalación en Thunderbird

- **Página de descarga**: https://hostinginfoal.github.io/thunderbird-mcp-ai/
- **Última versión (.xpi)**: https://github.com/hostinginfoal/thunderbird-mcp-ai/releases/latest/download/infoal-mcp-ai.xpi

1. Descarga el archivo `infoal-mcp-ai.xpi` desde la página de descarga o desde *Releases*.
2. En Thunderbird, abre **Herramientas → Complementos y temas** (`Ctrl+Shift+A`).
3. Pulsa el icono de engranaje arriba a la derecha → **Instalar complemento desde archivo...**.
4. Selecciona `infoal-mcp-ai.xpi` y acepta los permisos.
5. Una vez instalado, Thunderbird comprueba las nuevas versiones automáticamente desde `updates.json` conservando toda tu configuración.

---

## Configuración inicial y uso diario

1. **Ajustes iniciales**: introduce la URL de tu MCP (ej. `https://mcp.tudominio.com/mcp`) y tu token si corresponde, pulsa **Probar conexión MCP**, pega la API Key de tu proveedor de IA, pulsa **Cargar modelos de la API**, elige el modelo por defecto y guarda.
2. **Al leer un correo**: pulsa **Responder con IA (MCP)** en la barra del mensaje, añade una indicación opcional si lo deseas y pulsa **Generar borrador con IA**. Aunque cierres el popup, el proceso continúa en segundo plano y abrirá la ventana de respuesta al terminar.
3. **Al corregir un borrador**: en la barra superior de la ventana de redacción pulsa **Corregir / Reescribir con IA (MCP)**, escribe la corrección y pulsa **Corregir y reescribir borrador**.
