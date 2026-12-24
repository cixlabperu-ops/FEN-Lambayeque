# Handoff Maestro Frontend (UI/UX): Mapa de Inundaciones — Lambayeque

> **Propósito de este documento:** Servir como guía técnica y funcional completa para iniciar una **nueva conversación** y conectar los **datos reales** (capas geoespaciales reales de CENEPRED y GORE 2017, elementos expuestos reales por distrito, geocodificación de calles/distritos y backend/almacenamiento real para reportes ciudadanos y bitácora) preservando íntegramente el diseño **Liquid Glass**, la física **Apple Design** y todos los flujos UX ya validados.

---

## 1. Stack Técnico Consolidado

* **Framework:** Next.js `15.5+` (App Router, Turbopack) + React `19` + TypeScript (`strict: true`)
* **Estilos:** Tailwind CSS `v4` (`@tailwindcss/postcss`) + CSS personalizado en `src/app/globals.css`
* **Animaciones y Gestos:** `framer-motion` (springs críticamente amortiguados y transiciones `layoutId`) + Pointer Events nativos (drag 1:1, proyección de inercia, *rubber-banding*)
* **Motor de Mapas:** `maplibre-gl` `^5.1.0` con estilo base vectorial gratuito OpenFreeMap Positron (`https://tiles.openfreemap.org/styles/positron`)
* **Iconografía:** `lucide-react` (trazos limpios estilo SF Symbols)
* **Tipografía (unificada en toda la app):**
  * **Sistema nativo Apple** (`-apple-system`, `SF Pro Display/Text`, `Inter`, `system-ui`) con *optical sizing* para **toda** la aplicación (sin fuentes externas como Boldonse).
  * Jerarquía construida mediante **tamaño, peso (`font-black` / `font-extrabold` / `font-bold` / `font-semibold` / `font-medium`), *tracking* y *leading*** diferenciados para títulos grandes (`type-display`), subtítulos (`type-heading`), cuerpo y etiquetas (`type-caption`).

> **Regla crítica de rendimiento (no romper):** `maplibre-gl` es el **ÚNICO** elemento que usa WebGL. Queda prohibido usar WebGL2, Three.js o shaders en los componentes de UI; toda la estética **Liquid Glass** se mantiene en CSS puro.

---

## 2. Mapa de Carpetas y Rutas Exactas del Código

**Directorio raíz del proyecto:**  
`C:\Users\Diego Yglesias\.gemini\antigravity\scratch\mapa-inundaciones-lambayeque`

| Archivo / Carpeta | Ruta relativa | Responsabilidad | Qué cambiar al integrar datos reales |
| :--- | :--- | :--- | :--- |
| **Configuración** | `package.json` | Dependencias y scripts (`dev`, `build`, `start`, `lint`) | Agregar cliente de BD/API (ej. `@supabase/supabase-js`) o `pmtiles` si se usan tiles vectoriales grandes |
| **Configuración** | `next.config.ts` | Configuración Next.js (`images: { unoptimized: true }`) | Configurar dominios de imágenes si se activa optimización |
| **Layout raíz** | `src/app/layout.tsx` | Metadatos, `viewportFit: "cover"` para *safe areas* en iOS | Mantener sin cambios |
| **Estilos globales** | `src/app/globals.css` | Sistema completo **Liquid Glass**, color sólido `#fde26c`, tipografía óptica Apple, pines en mapa, accesibilidad (`prefers-reduced-motion` / `prefers-reduced-transparency`) | Eliminar `@font-face` / `.font-boldonse` y usar únicamente la fuente del sistema Apple en toda la app (sin alterar recetas Liquid Glass) |
| **Orquestador principal** | `src/app/page.tsx` | Estado global (pestaña activa `map`/`bitacora`, distrito actual, visibilidad de capas, filtro de fechas, reportes, flujo de reporte en 2 pasos, GPS, toast) | Reemplazar estado local `INITIAL_CITIZEN_REPORTS` por carga/mutaciones reales (API/Supabase) y persistencia de reportes |
| **Datos simulados (Mocks)** | `src/data/mockGeoData.ts` | 10 distritos + elementos expuestos, calles buscables, GeoJSON simulados de CENEPRED y GORE 2017, reportes simulados (con y sin foto), helpers de fechas y `findNearestDistrict` | **Archivo principal a sustituir/dividir** por servicios de datos reales, GeoJSON/PMTiles oficiales y polígonos reales de distritos |
| **Mapa interactivo** | `src/components/FloodMap.tsx` | Canvas MapLibre GL JS, capas vectoriales (`cenepred-fill/outline`, `gore2017-fill/outline`), pines con foto-tarjeta + punto de color, pines solo-punto para reportes sin foto, punto GPS | Apuntar `cenepred-source` y `gore2017-source` a tus GeoJSON/URL/PMTiles reales y ajustar estilos según los atributos reales de tus tablas |
| **Buscador superior** | `src/components/DistrictSearchBar.tsx` | Cápsula superior Liquid Glass para buscar distritos y calles con `flyTo()` suave | Conectar a catálogo completo de distritos/calles o geocodificador real (ej. Nominatim / Photon / tabla propia filtrada a Lambayeque) |
| **Dock inferior** | `src/components/BottomDock.tsx` | Barra inferior flotante simétrica (`grid-cols-3`) con **Capas**, **`+`**, **Clima/Bitácora**, marca activa con `layoutId` y efecto de onda al caer las gotas | Mantener sin cambios |
| **Panel de Capas** | `src/components/LayersModal.tsx` | Multi-selección de las 3 capas, control segmentado **"Filtrar fotos"** (`Todas \| 48 horas \| Mes`), botón `i` integrado que muestra resumen y fuentes dentro de la misma tarjeta; cierra al tocar fuera (sin `X`) | Actualizar los textos de fuentes oficiales en `LAYER_INFO_ITEMS` si añades metadatos/años exactos de tus capas reales |
| **Ubicador (Paso 1)** | `src/components/ReportPinPicker.tsx` | Pin fijo al centro de la pantalla estilo Uber/Apple Maps con rebote *spring* al soltar y coordenadas en vivo | Usar intersección real punto-en-polígono (o geocodificación inversa) para detectar el distrito exacto |
| **Formulario (Paso 2)** | `src/components/ReportModal.tsx` | Panel **"Reportar inundación"** con 2 tarjetas superiores (Ubicación marcada + Fecha con `/` automático y botón `HOY`), 3 pills sin iconos (`Tobillo`, `Rodilla`, `Cintura+`), sección **Evidencia** (0–3 fotos), **Autor** opcional con `@`, validación obligatoria y botón **Enviar** que se transforma en gota | Subir fotos reales a Storage (ej. Supabase Storage / S3 / R2) y enviar `POST` al backend real (con estado `pendiente` de revisión si aplica) |
| **Animación de envío** | `src/components/DropletRainOverlay.tsx` | Gota principal cayendo verticalmente + cascada de 11 gotas brillantes cayendo sobre el dock inferior con onda de impacto | Mantener sin cambios |
| **Tarjeta de detalle** | `src/components/ReportDetailCard.tsx` | Tarjeta compartida entre Mapa y Bitácora. Sin encabezados, sin `X`, sin flechas; carrusel swipe 1:1 con proyección de inercia + *rubber-banding* + toque en costados; solo círculos indicadores; versión compacta cuando no hay foto | Consumir URLs reales de fotos (Storage/CDN) y metadatos reales |
| **Vista Clima / Bitácora** | `src/components/DistrictBitacoraView.tsx` | Fondo amarillo sólido `#fde26c`, tipografía Apple con escala diferenciada para títulos/subtítulos/textos, lupa en extremo derecho, **Elementos en riesgo** (viviendas, colegios, hospitales), **Bitácora** / **Archivo histórico de inundaciones** con 1–3 fotos expandidas en abanico sin bordes blancos, galería por años (`Todas \| Año \| Mes`) y fondo amarillo desenfocado al expandir una foto | Reemplazar clases `font-boldonse` por la tipografía Apple del sistema con distintos tamaños/pesos, y conectar cifras reales CENEPRED + fotos históricas reales |
| **Notificaciones** | `src/components/LiquidToast.tsx` | Toast flotante superior Liquid Glass | Mantener sin cambios |

---

## 3. Reglas Críticas de Diseño UI/UX (Preservar Exactamente)

### A. Sistema Liquid Glass (CSS Puro en `src/app/globals.css`)
* `.liquid-glass` — Superficie base (buscador, botón GPS): `backdrop-filter: blur(24px) saturate(195%) brightness(1.04)`, borde blanco translúcido y bisel especular `inset`.
* `.liquid-glass-card` — Superficie más gruesa para tarjetas flotantes (`Capas`, `Reportar`, `ReportDetailCard`): `blur(34px) saturate(210%)`.
* `.liquid-glass-dock` — Cápsula del dock inferior: `blur(28px) saturate(200%)`.
* `.liquid-glass-cyan` / `.liquid-glass-send` — Botones activos turquesa/celeste con brillo interno superior.
* `.liquid-glass-well` / `.liquid-segmented-track` — Campos hundidos e interruptores segmentados estilo iOS.
* `.bitacora-atmosphere` — **Color sólido amarillo `#fde26c` sin degradados ni efectos de color**.
* `.liquid-glass-amber` — Tarjetas translúcidas cálidas sobre el fondo amarillo.
* **Accesibilidad Apple Design:** Reglas `@media (prefers-reduced-motion: reduce)` y `@media (prefers-reduced-transparency: reduce)` ya integradas.

### B. Principios de Interacción y Física (Apple Design)
1. **Cierre universal sin botones `"X"`:** Ninguna tarjeta flotante (`Capas`, `Reportar`, `ReportDetailCard`, selector de distrito) debe llevar botón `"X"`. Todas se cierran al presionar fuera de la tarjeta.
2. **Respuesta instantánea en `pointer-down`:** Todos los controles interactivos usan `.liquid-press` (`active:scale(0.96)` en `100ms ease-out`).
3. **Springs críticamente amortiguados por defecto:** `type: "spring", bounce: 0, duration: 0.34–0.36` en paneles, pestañas (`layoutId`) y expansiones; ligero rebote (`bounce: 0.14`) reservado únicamente al soltar gestos con inercia (carrusel de fotos).
4. **Carrusel de fotos sin flechas ni encabezados:**
   * Sin texto superior (`"Foto 1 de 2"` eliminado) y sin flechas `<` / `>`.
   * Solo círculos indicadores abajo cuando hay 2 o 3 fotos.
   * El usuario cambia de foto **arrastrando 1:1 horizontalmente** (con proyección de momento y *rubber-banding* en extremos) o **tocando los costados izquierdo/derecho** de la foto.
5. **Tipografía Apple unificada con escala jerárquica (sin Boldonse):**
   * Usar **exclusivamente** la tipografía nativa del sistema Apple (`--font-sans`) en **toda** la aplicación, diferenciando la jerarquía con tamaños, pesos y *tracking* óptico:
     * **Título principal de distrito (vista Clima):** `text-[34px] sm:text-[38px] font-black leading-[1.15] tracking-[-0.028em] py-1` (con altura suficiente para que nunca se corten descendentes como `y`/`g`/`p` ni acentos).
     * **Subtítulos de sección** (`Elementos en riesgo`, `Bitácora`, `Capas`, `Reportar inundación`): `text-[18px]–[21px] font-extrabold tracking-[-0.018em] leading-[1.2]`.
     * **Encabezados de año y etiquetas secundarias:** `text-[15px]–[16px] font-bold`.
     * **Textos de cuerpo y metadatos:** `text-[13px]–[14px] font-medium` / `font-semibold` con *tracking* cercano a `0`.
     * **Captions / auxiliares:** `text-[11px]–[12px] font-semibold tracking-[0.01em]`.

### C. Reglas Exactas de Cada Pantalla
* **Dock inferior:** 3 columnas simétricas (`grid-cols-3`) con iconos matemáticamente centrados (**Capas**, **`+`** turquesa al centro, **Nube/Bitácora**) y píldora activa deslizante (`layoutId="dock-active-pill"`).
* **Panel de Capas:**
  * Multi-selección simultánea: `Peligro de inundación`, `Calles inundadas 2017`, `Reportes`.
  * Al activar `Reportes`, despliega debajo **`Filtrar fotos`** con selector segmentado **`Todas` | `48 horas` | `Mes`**.
  * Icono **`i` (Información)** en la esquina superior derecha que transforma el contenido **dentro de la misma tarjeta** para mostrar el resumen y fuente de cada capa (con botón de regreso en el mismo lugar).
* **Pines en el mapa:**
  * Reporte **con fotos (1 a 3):** tarjeta fotográfica redondeada sin borde blanco grueso flotando encima del punto de color según severidad.
  * Reporte **sin fotos:** únicamente el punto de color en el mapa; al tocarlo muestra tarjeta compacta con metadata (fecha, nivel del agua y distrito).
* **Panel `"Reportar inundación"`:**
  * Fila superior de 2 tarjetas: `Ubicación marcada` (distrito + coordenadas, tocable para reajustar pin) y `Fecha` (input numérico con `/` automático + botón rápido **`HOY`**).
  * `Nivel del agua`: 3 botones horizontales **sin iconos** y selección única: **`Tobillo`** (amarillo), **`Rodilla`** (naranja) y **`Cintura+`** (rojo coral).
  * `Evidencia`: etiqueta estrictamente `"Evidencia"` (opcional, máximo 3 fotos).
  * `Autor de la foto (opcional)`: al guardarse siempre inicia con `@`; si está vacío no se muestra en la tarjeta.
  * **Validación:** `Ubicación`, `Fecha` y `Nivel del agua` son **obligatorios**; `Evidencia` y `Autor` son **opcionales**.
  * **Envío:** Botón `Enviar` a ancho completo que al presionarse se transforma en una gota cayendo verticalmente, cierra el panel y dispara la lluvia de gotas sobre el dock inferior.
* **Vista de Clima / Elementos en riesgo y Bitácora:**
  * Encabezado: Nombre del distrito (izquierda) + **Lupa en el extremo derecho**.
  * `Elementos en riesgo`: sin etiqueta `CENEPRED`, 3 tarjetas (`viviendas`, `colegios`, `hospitales`).
  * `Bitácora` + subtítulo `Archivo histórico de inundaciones`: sin contenedor rectangular, sin barra inferior y sin bordes blancos en las fotos; muestra 1, 2 o máximo 3 fotos grandes en abanico. Al tocarlas abre la galería agrupada por años con filtro **`Todas` | `Año` | `Mes`**.
  * Al tocar una foto en la galería, el contenido distrital se desvanece detrás de un **fondo amarillo desenfocado** y se expande la misma `ReportDetailCard`.

---

## 4. Contratos de Datos para Conectar Datos Reales

### A. Distritos y Elementos Expuestos (CENEPRED)
```ts
export interface ExposedElements {
  viviendas: number;
  colegios: number;
  hospitales: number;
}

export interface District {
  id: string;                 // slug único (ej. "chiclayo", "pimentel", "jose-leonardo-ortiz")
  name: string;               // nombre visible
  province: string;           // "Chiclayo" | "Lambayeque" | "Ferreñafe"
  coordinates: [number, number]; // [lng, lat] centroide para flyTo
  zoom: number;               // nivel de zoom recomendado (14 - 15)
  exposed: ExposedElements;   // cifras reales CENEPRED por distrito
}
```

### B. Capas Geoespaciales Reales (CENEPRED y GORE 2017)
* **Formato esperado por MapLibre GL JS:** GeoJSON (`WGS84 / EPSG:4326`, coordenadas `[lng, lat]`) o PMTiles/Vector Tiles si el archivo supera ~5–10 MB para mantener 60fps en móvil.
* **Capa 1 (`cenepred-source`):** Polígonos con propiedad de nivel de peligro (ej. `nivel_riesgo`: `'medio' | 'alto' | 'muy_alto'` o el nombre exacto de columna de tu shapefile/GeoJSON CENEPRED).
* **Capa 2 (`gore2017-source`):** Polígonos o líneas de calles inundadas 2017 (ajustar `type: "fill"` o `"line"` en `FloodMap.tsx` según la geometría real de tu capa GORE 2017).

### C. Reportes Ciudadanos y Bitácora Histórica
```ts
export type FloodSeverity = "tobillo" | "rodilla" | "cintura";

export interface CitizenReport {
  id: string;
  autor?: string;             // opcional; siempre con prefijo "@"
  nivel: FloodSeverity;       // obligatorio
  fotos: string[];            // 0 a 3 URLs públicas (opcional)
  fechaEvento: string;        // "DD/MM/AAAA" (obligatorio)
  createdAt: string;          // ISO 8601
  distritoId: string;         // calculado según ubicación real (punto en polígono distrital)
  distritoNombre: string;
  referencia: string;
  coordinates: [number, number]; // [lng, lat]
  estado?: "pendiente" | "aprobado" | "rechazado"; // recomendado para moderación en backend
}
```

---

## 5. Prompt Listo para Iniciar la Nueva Conversación

Copia y pega el siguiente bloque al abrir tu nueva conversación (adjuntando tus archivos reales de datos o indicando tu base de datos/Supabase):

```markdown
Vamos a continuar desarrollando la aplicación web mobile-first **Mapa de Inundaciones — Lambayeque** ubicada en:
`C:\Users\Diego Yglesias\.gemini\antigravity\scratch\mapa-inundaciones-lambayeque`

Por favor lee primero el documento de handoff completo en:
`@[C:\Users\Diego Yglesias\.gemini\antigravity\scratch\mapa-inundaciones-lambayeque\HANDOFF_FRONTEND_DATOS_REALES.md]`

### Reglas estrictas para esta fase:
1. **NO modificar el diseño visual, layout, animaciones ni UX ya aprobados** (sistema Liquid Glass en CSS puro sin WebGL en la UI, física Apple Design, tipografía nativa Apple unificada con distintos tamaños para títulos/subtítulos/textos — sin Boldonse —, cierre al tocar fuera sin botones "X", carrusel swipe sin flechas, dock inferior de 3 columnas, animación de gotas al enviar, vista de Clima/Bitácora con fondo sólido `#fde26c`).
2. **Objetivo de esta conversación:** Reemplazar los datos simulados de `src/data/mockGeoData.ts` por mis **datos reales** (manteniendo alto rendimiento a 60fps en móvil):
   - Capa real de Peligro de Inundación (CENEPRED).
   - Capa real de Calles Inundadas 2017 (GORE Lambayeque).
   - Datos reales de Elementos en Riesgo por distrito (viviendas, colegios, hospitales) y polígonos/límites reales de distritos para detectar automáticamente el distrito de cada reporte.
   - Conexión real para guardar y consultar Reportes Ciudadanos + fotos de la Bitácora (hasta 3 fotos por reporte).

Te comparto ahora mis archivos/fuentes de datos reales para que analices su estructura y propongas el plan de integración antes de editar el código:
[AQUÍ ADJUNTAS TUS ARCHIVOS GEOJSON / CSV / SHAPEFILES / CREDENCIALES O DETALLES DE SUPABASE]
```
