# Arquitectura Frontend y Guía de Handoff a Backend — FEN Lambayeque

**Proyecto:** FEN Lambayeque — Mapa de Inundaciones (Mobile-First Web App)  
**Ruta raíz del proyecto:** `C:\Users\Diego Yglesias\.gemini\antigravity\scratch\mapa-inundaciones-lambayeque`  
**Objetivo:** Plataforma ciudadana móvil para consultar el peligro de inundación por calle/zona (CENEPRED SIGRID), zonas inundadas históricas (GORE 2017), elementos expuestos (viviendas, colegios y establecimientos de salud), monitoreo meteorológico en vivo (SENAMHI) y reportes ciudadanos geolocalizados con evidencia fotográfica.

---

## 1. Stack Técnico y Sistema de Diseño

| Capa | Tecnología | Detalles clave |
| :--- | :--- | :--- |
| **Framework** | Next.js `15.5.x` (App Router) + React `19` + TypeScript (`strict: true`) | Renderizado híbrido + Route Handlers server-side (`/api/tiles/[file]`, `/api/senamhi`) |
| **Estilos** | Tailwind CSS `v4` (`@tailwindcss/postcss`) + CSS puro Liquid Glass | Sin WebGL2/Three.js en la UI (solo `maplibre-gl` usa WebGL) |
| **Color principal** | `#a1fcff` | Fondo de vista Clima, acentos Liquid Glass, botones primarios, gota de animación y vista Legal |
| **Tipografía** | **Poppins** local (`/public/fonts/poppins/*.ttf`) | Títulos de distrito: **Bold 700**; Subtítulos: **Medium 500**; Texto normal: **Light 300** |
| **Animaciones y gestos** | `framer-motion` + Pointer Events nativos | Springs críticamente amortiguados (`bounce: 0`), carrusel 1:1 con inercia y *rubber-banding*, transformación foto → gota vertical al cerrar |
| **Mapa y cartografía** | `maplibre-gl` `^5.1.0` + `pmtiles` `^4.5.0` | Estilo base OpenFreeMap Positron con atribución colapsada en botón `"i"`, streaming PMTiles v3 a 60fps |
| **Iconografía** | `lucide-react` | Iconos de trazo limpio estilo SF Symbols |

---

## 2. Mapa Completo de Carpetas y Archivos

### A. Configuración y Entorno
| Archivo | Responsabilidad |
| :--- | :--- |
| `package.json` | Dependencias (`next`, `react`, `maplibre-gl`, `pmtiles`, `framer-motion`, `lucide-react`) y scripts (`dev`, `build`, `start`, `lint`). |
| `next.config.ts` | Configuración de Next.js (`images: { unoptimized: true }`). |
| `tsconfig.json` | Configuración TypeScript estricto y alias `@/* -> ./src/*`. |
| `postcss.config.mjs` | Plugin `@tailwindcss/postcss` para Tailwind v4. |
| `.env.local` | Variable privada de servidor `SENAMHI_API_KEY` (no se expone al navegador ni debe subirse a Git). |

### B. App Router y Endpoints Server-Side (`src/app/`)
| Archivo | Responsabilidad |
| :--- | :--- |
| `src/app/layout.tsx` | Layout raíz HTML (`lang="es"`), metadatos PWA/iOS (`viewportFit: "cover"`, `themeColor: "#a1fcff"`). |
| `src/app/globals.css` | Registro `@font-face` de **Poppins** (300–900), sistema **Liquid Glass** (`.liquid-glass`, `.liquid-glass-card`, `.liquid-glass-dock`, `.liquid-glass-cyan`, `.liquid-glass-send`, `.liquid-glass-amber`), fondo `#a1fcff` (`.bitacora-atmosphere`), pines fotográficos, botón `"i"` de OpenFreeMap colapsado y accesibilidad (`prefers-reduced-motion`, `prefers-reduced-transparency`). |
| `src/app/page.tsx` | **Orquestador principal de estado:** pestaña activa (`map` / `bitacora`), distrito seleccionado, visibilidad de las 4 capas, filtro temporal de reportes, lista de reportes (con persistencia temporal en `localStorage`), flujo de reporte en 2 pasos (`picking` → `form`), tarjeta de detalle de reporte, tarjeta de detalle de zona/elemento expuesto, vista completa de Información Legal (`z-60` preservando el estado del formulario), GPS y toasts. |
| `src/app/api/tiles/[file]/route.ts` | Servidor de **HTTP Byte Serving (`206 Partial Content`)** para entregar el archivo vectorial `public/tiles/cenepred_peligro.pmtiles` a MapLibre/PMTiles tanto en desarrollo como en producción. |
| `src/app/api/senamhi/route.ts` | Proxy server-side que sirve `public/data/senamhi_lambayeque_distritos.json` y refresca cada **30 min** las lecturas en tiempo real de las últimas 24 h contra la API de Interoperabilidad de SENAMHI usando `process.env.SENAMHI_API_KEY` (con respaldo automático al JSON local). |

### C. Componentes de Interfaz (`src/components/`)
| Archivo | Responsabilidad |
| :--- | :--- |
| `src/components/FloodMap.tsx` | Canvas interactivo MapLibre GL JS (único componente WebGL). Registra protocolo `pmtiles://`, renderiza: (1) **Peligro de inundación** (`cenepred-fill/outline` vía PMTiles), (2) **Zonas inundadas 2017** (`gore2017-fill/outline` vía GeoJSON), (3) **Elementos expuestos** (`manzanas`, círculos agrupados de viviendas, iconos hi-DPI de instituciones educativas y establecimientos de salud), (4) **Reportes ciudadanos** (tarjetas fotográficas o punto de color) y marcador GPS. Maneja clics en polígonos/marcadores y colapsa la atribución OpenFreeMap dentro del botón `"i"`. |
| `src/components/DistrictSearchBar.tsx` | Cápsula superior Liquid Glass en el mapa para buscar cualquiera de los **38 distritos** de Lambayeque, avenidas urbanas o sectores críticos de SIGRID con `flyTo()` suave. |
| `src/components/BottomDock.tsx` | Barra inferior flotante simétrica de 3 columnas (`Capas`, `+`, `Clima`) con píldora activa animada (`layoutId`) y onda de impacto al caer las gotas. |
| `src/components/LayersModal.tsx` | Panel flotante de multi-selección de capas (`Peligro de inundación`, `Zonas inundadas 2017`, `Elementos expuestos`, `Reportes` + selector segmentado `Todas \| 48 horas \| Mes`), botón `"i"` integrado con resumen y fuentes oficiales, autoajustado con `maxHeight` para no sobrepasar nunca el buscador superior. Cierre tocando fuera (sin botón `X`). |
| `src/components/ReportPinPicker.tsx` | Paso 1 del reporte: pin fijo al centro de la pantalla con animación *spring*, detección automática de distrito mediante anclas espaciales SIGRID y coordenadas en vivo. |
| `src/components/ReportModal.tsx` | Paso 2 del reporte: **Ubicación marcada**, **Fecha** (`DD/MM/AAAA` con botón `HOY`, acepta cualquier fecha histórica o actual), **Nivel del agua** (`Tobillo`, `Rodilla`, `Cintura+`), **Evidencia** (1 a 3 fotos obligatorias, compresión JPEG cliente), **Autor de la foto** (obligatorio, **máximo 20 caracteres**, prefijo `@`), botón **Enviar** que se transforma en gota (toast `"Reporte enviado con éxito."`) y línea legal inferior con enlaces clicables a **Términos** y **Privacidad** (sin perder datos al volver). |
| `src/components/DropletRainOverlay.tsx` | Animación de gota principal + cascada de 11 gotas cayendo sobre el dock inferior al enviar un reporte. |
| `src/components/ReportDetailCard.tsx` | Tarjeta compartida (Mapa y Bitácora) con carrusel swipe 1:1 (inercia + *rubber-banding* + toque en costados) sin flechas ni `X`. Al cerrar una foto desde el mapa, ejecuta la animación rápida donde la tarjeta se transforma en una **única gota `#a1fcff` que cae verticalmente**. |
| `src/components/ExposedDetailCard.tsx` | Tarjeta flotante Liquid Glass (sin `X`, cierra tocando fuera) para inspeccionar: **Zonas de peligro CENEPRED** (escala visual de colores Medio/Alto/Muy alto + explicación + fuente), **Zonas inundadas 2017 GORE** (extensión `ha`/`m²` + toma aérea 08/02/2017), **Viviendas agrupadas**, **Instituciones educativas expuestas** y **Establecimientos de salud expuestos**. |
| `src/components/DistrictBitacoraView.tsx` | Vista **Clima** sobre fondo `#a1fcff`: cabecera con nombre de distrito (Poppins Bold 700) y lupa (buscador minimalista solo con nombres de distritos), **Elementos en riesgo** reales, módulo **Monitoreo SENAMHI**, **Bitácora** (abanico de fotos + galería agrupada por años con el mismo botón **`"← Volver"`** de Información Legal), crédito `@cixlab___` (Instagram) y botón de acceso a **Información Legal**. |
| `src/components/LegalInfoView.tsx` | Pantalla completa dedicada a **Información Legal** (`z-60`, encabezado fijo con botón `"← Volver"` y 3 acordeones: Descargo de Responsabilidad / Aviso Legal, Política de Privacidad Ley N.° 29733 con flujo transfronterizo Supabase + Cloudflare R2 y correo `cix.labperu@gmail.com`, y Términos de Uso de Reportes Ciudadanos — permitiendo fotografías históricas de cualquier fecha/año siempre que se registre su fecha real). |
| `src/components/LiquidToast.tsx` | Notificaciones flotantes superiores Liquid Glass (incluyendo `"Reporte enviado con éxito."`). |
| `src/components/senamhi/SenamhiMonitor.tsx` | Wrapper React del módulo SENAMHI con refresco cada 30 min y emparejamiento exacto de los 38 distritos (incluyendo alias `Puerto Eten` y `Mesones Muro`). |
| `src/components/senamhi/clima-senamhi.js` & `.css` | Módulo encapsulado de **Monitoreo SENAMHI** con 3 pestañas: **`Resumen`** (nombre de estación sin km + 2 tarjetas en paralelo: `Lluvia últimas 24h` y `Lluvia mensual (<Mes actual>)` en mm, sin gráfico), **`Pronóstico`** (tarjetas sólidas 24 h / 1 h–2 h / quebradas) y **`Estación`** (`Estación <Nombre>` al mismo nivel tipográfico + distancia a la capital distrital como único subtítulo + gráfica SVG mensual desde noviembre con líneas `Normal` y `Niño 1998`). |

### D. Datos y Assets Geoespaciales (`src/data/` y `public/`)
| Archivo | Origen / Tamaño | Uso |
| :--- | :--- | :--- |
| `src/data/realDistricts.generated.ts` | Generado desde SIGRID + GORE | 38 distritos reales con cifras expuestas, 2,298 anclas espaciales para detección de distrito y sectores críticos SIGRID. |
| `src/data/mockGeoData.ts` | Tipos + catálogo + reportes muestra | Interfaces TypeScript (`District`, `CitizenReport`, `FloodSeverity`), helpers de fecha/filtros, calles y 9 reportes de demostración con fotos locales. |
| `public/tiles/cenepred_peligro.pmtiles` | CENEPRED SIGRID (`13.01 MB`, original `226 MB`) | Vector tiles PMTiles v3 (`z8–z14`, 746 tiles, 103,146 polígonos) con `nivel_riesgo`, `origen`, `distrito`, `lugar`, `tipo_inu` y `fuente`. |
| `public/data/gore_2017.geojson` | GORE Lambayeque OPDT (`1.05 MB`) | 841 polígonos reales de empozamiento persistente (08/02/2017) en Chiclayo Conurbado. |
| `public/data/zonas_viviendas_agrupadas.geojson` | Cruce SIGRID INEI (`110 KB`) | 362 grupos de viviendas dentro de áreas inundables. |
| `public/data/infraestructura_expuesta.geojson` | Cruce SIGRID MINEDU/MINSA (`115 KB`) | 224 instituciones educativas y 118 establecimientos de salud expuestos. |
| `public/data/manzanas_expuestas.geojson` | Cruce SIGRID INEI (`750 KB`) | 2,618 manzanas urbanas expuestas (`z >= 13.5`). |
| `public/data/senamhi_lambayeque_distritos.json` | Actualizador SENAMHI | Base completa de los 38 distritos, 14 estaciones, avisos y series históricas. |
| `public/images/reports/*.jpg` | 6 fotografías de muestra | Evidencias locales de demostración en Chiclayo, JLO, Pimentel y Santa Victoria. |
| `public/fonts/poppins/*.ttf` | Familia tipográfica Poppins | Pesos 300 a 900 servidos localmente. |

---

## 3. Resumen de Construcción del Frontend (Estado Actual)
1. **Cartografía real optimizada para móvil:** Los 222.7 MB de huellas CENEPRED + áreas de exposición fueron transformados a un único archivo PMTiles v3 (`13.01 MB`) servido vía byte-ranges, logrando fluidez de 60fps en móvil sin saturar memoria.
2. **Inteligencia territorial por distrito:** Todos los 38 distritos cuentan con cifras reales de elementos en riesgo (viviendas, colegios, salud), detección automática por coordenadas y cruce interactivo de polígonos y marcadores.
3. **Integración climática en vivo:** La vista Clima integra el módulo SENAMHI con proxy seguro en el servidor (`/api/senamhi`) usando `SENAMHI_API_KEY` en `.env.local`.
4. **Cumplimiento legal y UX móvil refinada:** Se aplicó el color de marca `#a1fcff`, tipografía **Poppins** jerarquizada, validación completa del formulario de reportes, vista dedicada de **Información Legal (Ley N.° 29733)** accesible desde Clima y desde el formulario sin perder datos, y animación de gota al cerrar fotografías.

---

## 4. Plan de Continuación: Etapa Backend (Supabase + Cloudflare R2)

Para pasar de persistencia local (`localStorage` + reportes de muestra) a un sistema colaborativo en producción con moderación manual:

### A. Base de datos — Supabase (PostgreSQL + PostGIS)
1. **Tabla `citizen_reports`:**
   - `id` (`uuid`, PK)
   - `autor` (`varchar(21)`, not null — prefijo `@` + máximo 20 caracteres del nombre de autor)
   - `nivel` (`text`, check `in ('tobillo', 'rodilla', 'cintura')`)
   - `fecha_evento` (`date`, not null)
   - `distrito_id` (`text`, not null) y `distrito_nombre` (`text`, not null)
   - `referencia` (`text`)
   - `geom` (`geometry(Point, 4326)`, índice espacial GIST) o `lng`/`lat` (`double precision`)
   - `fotos` (`jsonb`, array de 1 a 3 URLs públicas en Cloudflare R2)
   - `estado` (`text`, default `'pendiente'`, check `in ('pendiente', 'aprobado', 'rechazado')`)
   - `created_at` (`timestamptz`, default `now()`)
   - `reviewed_at` (`timestamptz`, nullable)
2. **Row Level Security (RLS):**
   - `SELECT` público únicamente donde `estado = 'aprobado'`.
   - `INSERT` controlado mediante Route Handler server-side (`/api/reports`) con rate-limiting y validación de esquema, forzando `estado = 'pendiente'`.
   - `UPDATE` / `DELETE` restringido al rol administrador (panel de moderación).

### B. Almacenamiento de Fotografías — Cloudflare R2
1. **Flujo de subida seguro:**
   - El frontend solicita URL prefirmada (`POST /api/uploads/presign`) o sube vía `POST /api/reports` (validando MIME `image/jpeg|webp|png`, tamaño máx. 2–3 MB por foto, máx. 3 fotos, eliminando metadatos EXIF por privacidad).
   - Al **rechazar** un reporte en moderación (o ante solicitud ARCO al correo `cix.labperu@gmail.com`), un endpoint administrativo elimina los objetos de R2 permanentemente y actualiza/borra el registro en Supabase.

### C. Endpoints Next.js a implementar en la etapa Backend
| Endpoint | Método | Función |
| :--- | :--- | :--- |
| `/api/reports` | `GET` | Devuelve reportes aprobados (`?range=todas\|48h\|mes`, `?distritoId=...`), reemplazando `INITIAL_CITIZEN_REPORTS` en `src/app/page.tsx`. |
| `/api/reports` | `POST` | Valida payload, sube fotos a Cloudflare R2 y guarda reporte en Supabase con `estado = 'pendiente'`. |
| `/api/admin/reports` | `GET` / `PATCH` / `DELETE` | Panel privado de moderación para aprobar o rechazar reportes (eliminando fotos rechazadas de R2). |
| Cron / Worker SENAMHI | Cada 30 min | Ejecutar `actualizar_datos_senamhi.py` en servidor/VPS con IP autorizada por SENAMHI y publicar el JSON actualizado en Cloudflare R2 / Supabase Storage para que `/api/senamhi` lo consuma siempre fresco. |
