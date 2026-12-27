import {
  LAMBAYEQUE_DEPT_PATH,
  LAMBAYEQUE_DISTRICT_PATHS,
  LAMBAYEQUE_LAND_PATH,
  LAMBAYEQUE_MAP_VIEWBOX,
  LAMBAYEQUE_REF_CITIES,
} from "./lambayeque-map-paths.js";

/**
 * Módulo Clima SENAMHI v2 — 3 pestañas (Resumen · Pronóstico · Estación)
 *
 * - Resumen: muestra el banner de alerta SOLO si hay algún aviso activo en el distrito,
 *   la estación más cercana con su acumulado 24h y la lluvia acumulada mensual desde
 *   noviembre en adelante (sumando barras automáticamente conforme existan nuevos meses),
 *   con tooltip flotante al pasar el mouse o tocar la barra.
 * - Avisos: muestra siempre los 3 avisos (24h, pronóstico corto plazo 1h/2h a selección
 *   y activación de quebradas), tenga o no aviso el distrito.
 * - Estación: detalle de la estación de referencia más cercana + gráfica mensual desde
 *   noviembre, mostrando los botones de líneas de referencia ("Normal" y "Niño 1998")
 *   únicamente en las estaciones que cuenten con esa serie histórica.
 */

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function titleCase(str) {
  return String(str ?? "")
    .toLowerCase()
    .replace(/(^|\s)\S/g, (l) => l.toUpperCase());
}

function formatActShort(actualizadoEn) {
  if (!actualizadoEn) return "Hoy";
  const m = String(actualizadoEn).match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
  if (!m) return actualizadoEn;
  const now = new Date();
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const prefix = `${y}-${mo}-${d}` === `${m[1]}-${m[2]}-${m[3]}` ? "Hoy" : `${m[3]}/${m[2]}`;
  return `Act. ${prefix} · ${m[4]}`;
}

/**
 * Extrae los meses de la temporada continua de lluvias a partir de Noviembre 2026
 * (Nov 2026, Dic 2026, Ene 2027, Feb 2027, Mar 2027, Abr 2027, ...),
 * preservando 2026 sin sobrescribirlo al cambiar de año y emparejando cada mes
 * con su valor histórico Normal y El Niño 1997-1998.
 */
function getSeasonMonthsFromNov(mensual) {
  const defaultMeses = [
    "Ene", "Feb", "Mar", "Abr", "May", "Jun",
    "Jul", "Ago", "Set", "Oct", "Nov", "Dic",
  ];
  const meses = (Array.isArray(mensual.meses) && mensual.meses.length >= 12)
    ? mensual.meses
    : defaultMeses;
  const p26 = mensual.precipitacion_2026_mm || [];
  const p27 = mensual.precipitacion_2027_mm || [];
  const norm = mensual.normal_mensual_mm || [];
  const nino = mensual.nino_97_98_mensual_mm || [];

  const items = [];
  // 1) Noviembre y Diciembre 2026 (índices 10 y 11)
  for (let i = 10; i <= 11; i++) {
    const val = p26[i];
    items.push({
      label: meses[i] || defaultMeses[i],
      anio: 2026,
      val: typeof val === "number" ? val : 0,
      hasVal: typeof val === "number",
      normal: typeof norm[i] === "number" ? norm[i] : null,
      nino: typeof nino[i] === "number" ? nino[i] : null,
    });
  }

  // 2) Meses de 2027 conforme existan datos (o hasta el mes actual si ya estamos en 2027)
  const now = new Date();
  let last2027Idx = -1;
  if (Array.isArray(p27)) {
    for (let i = 0; i < Math.min(12, p27.length); i++) {
      if (typeof p27[i] === "number" && !Number.isNaN(p27[i])) {
        last2027Idx = i;
      }
    }
  }
  if (now.getFullYear() === 2027) {
    last2027Idx = Math.max(last2027Idx, now.getMonth());
  } else if (now.getFullYear() > 2027 && last2027Idx >= 0) {
    last2027Idx = Math.max(last2027Idx, 3); // Al menos hasta Abr 2027 si hubo temporada
  }

  for (let i = 0; i <= last2027Idx; i++) {
    const val = Array.isArray(p27) ? p27[i] : undefined;
    items.push({
      label: meses[i] || defaultMeses[i],
      anio: 2027,
      val: typeof val === "number" && !Number.isNaN(val) ? val : 0,
      hasVal: typeof val === "number" && !Number.isNaN(val),
      normal: typeof norm[i] === "number" ? norm[i] : null,
      nino: typeof nino[i] === "number" ? nino[i] : null,
    });
  }

  return items;
}

/**
 * Construye el Mapa estático SVG de Intensidad (Aviso 24h SENAMHI) para Lambayeque.
 * - Usa los polígonos WFS reales recortados al departamento (`mapaAviso24h.zonas`).
 * - Si un snapshot antiguo aún no trae `mapaAviso24h`, colorea los 38 distritos como respaldo.
 * - Coloca los 3 puntos de referencia pedidos (Olmos, Ferreñafe, Chiclayo) con su nombre encima.
 */
function buildAviso24hIntensityMapSVG(mapaAviso24h, allDistritos) {
  const { width, height } = LAMBAYEQUE_MAP_VIEWBOX;
  const zonas = (mapaAviso24h && typeof mapaAviso24h === "object" && mapaAviso24h.zonas) || null;
  const hasWfsZones = Boolean(
    zonas && (zonas["2"] || zonas["3"] || zonas["4"])
  );

  const COLOR_BY_LVL = {
    2: "#fceb1e", // Moderada (amarillo)
    3: "#f59e0b", // Fuerte (naranja)
    4: "#ef4444", // Extrema (rojo)
  };

  let outsideZonesSvg = "";
  let insideZonesSvg = "";

  if (hasWfsZones) {
    // Contexto suave de la tormenta fuera del límite departamental (sobre tierra, sin invadir mar)
    const outPaths = ["2", "3", "4"]
      .filter((k) => typeof zonas[k] === "string" && zonas[k].trim())
      .map(
        (k) =>
          `<path d="${escapeHtml(zonas[k])}" fill="${COLOR_BY_LVL[Number(k)]}" fill-rule="evenodd" />`
      )
      .join("");
    if (outPaths) {
      outsideZonesSvg = `<g clip-path="url(#senamhi-land-clip)" opacity="0.22">${outPaths}</g>`;
    }

    // Zonas de intensidad vivas recortadas estrictamente al Departamento de Lambayeque
    const inPaths = ["2", "3", "4"]
      .filter((k) => typeof zonas[k] === "string" && zonas[k].trim())
      .map(
        (k) =>
          `<path d="${escapeHtml(zonas[k])}" fill="${COLOR_BY_LVL[Number(k)]}" fill-rule="evenodd" />`
      )
      .join("");
    insideZonesSvg = inPaths;
  } else if (Array.isArray(allDistritos) && allDistritos.length > 0) {
    // Respaldo automático por distrito si el snapshot previo aún no contiene `mapa_aviso_24h`
    const distFills = [];
    for (const d of allDistritos) {
      const ub = String(d?.ubigeo || "").trim();
      const dPath = LAMBAYEQUE_DISTRICT_PATHS[ub];
      const lvl = Number(d?.avisos?.lluvias_24h?.nivel_maximo || 1);
      if (dPath && COLOR_BY_LVL[lvl]) {
        distFills.push(
          `<path d="${dPath}" fill="${COLOR_BY_LVL[lvl]}" />`
        );
      }
    }
    insideZonesSvg = distFills.join("");
  }

  // Malla sutil de límites distritales dentro de Lambayeque
  const districtMeshSvg = Object.values(LAMBAYEQUE_DISTRICT_PATHS)
    .map((p) => `<path d="${p}" />`)
    .join("");

  // Puntos de referencia (Olmos, Ferreñafe, Chiclayo) con su nombre centrado encima del punto
  const citiesSvg = LAMBAYEQUE_REF_CITIES.map(
    (c) => `
      <g class="senamhi-map-city">
        <text x="${c.x.toFixed(1)}" y="${(c.y - 6.2).toFixed(1)}"
              text-anchor="middle"
              font-size="11"
              font-weight="700"
              fill="#0f172a"
              stroke="#ffffff"
              stroke-width="3.2"
              stroke-linejoin="round"
              paint-order="stroke">${escapeHtml(c.name)}</text>
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.1"
                fill="#0f172a" stroke="#ffffff" stroke-width="1.4" />
      </g>
    `
  ).join("");

  return `
    <svg class="senamhi-intensity-svg" viewBox="0 0 ${width} ${height}" role="img"
         aria-label="Mapa estático de intensidad de lluvias 24 horas en el departamento de Lambayeque">
      <defs>
        <clipPath id="senamhi-land-clip">
          <path d="${LAMBAYEQUE_LAND_PATH}" />
        </clipPath>
        <clipPath id="senamhi-dept-clip">
          <path d="${LAMBAYEQUE_DEPT_PATH}" />
        </clipPath>
      </defs>

      <!-- Océano Pacífico -->
      <rect x="0" y="0" width="${width}" height="${height}" fill="#e6f1f7" />

      <!-- Masa continental vecina (Piura, Cajamarca, La Libertad) -->
      <path d="${LAMBAYEQUE_LAND_PATH}" fill="#f4f1ea" stroke="#cbd5e1" stroke-width="0.9" />

      <!-- Continuidad tenue del aviso fuera del límite departamental -->
      ${outsideZonesSvg}

      <!-- Interior del Departamento de Lambayeque (base blanca = Nivel 1 Sin peligro + niveles 2/3/4) -->
      <g clip-path="url(#senamhi-dept-clip)">
        <path d="${LAMBAYEQUE_DEPT_PATH}" fill="#f8fafc" />
        ${insideZonesSvg}
        <g fill="none" stroke="rgba(15, 23, 42, 0.13)" stroke-width="0.65">
          ${districtMeshSvg}
        </g>
      </g>

      <!-- Contorno oficial del Departamento de Lambayeque -->
      <path d="${LAMBAYEQUE_DEPT_PATH}" fill="none" stroke="#0f172a" stroke-width="1.7" stroke-linejoin="round" />

      <!-- Puntos de referencia: Olmos, Ferreñafe y Chiclayo -->
      ${citiesSvg}
    </svg>
  `;
}

/**
 * Formatea el rango estimado de precipitación (pp_min_mm / pp_max_mm) del Nowcasting GOES-19.
 * Ej.: (0.8, 2) -> "0.8–2 mm", (2, 5) -> "2–5 mm", (30, null/999) -> "> 30 mm".
 */
function formatNowcastMmRange(nowc) {
  if (!nowc || Number(nowc.nivel_maximo || 0) < 1) return "";
  const rawMin = nowc.pp_min_mm;
  const rawMax = nowc.pp_max_mm;
  const hasMin = typeof rawMin === "number" && Number.isFinite(rawMin) && rawMin >= 0;
  const hasMax = typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0 && rawMax < 900;
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ""));

  if (hasMin && hasMax) {
    if (Math.abs(rawMin - rawMax) < 0.05) return `~${fmt(rawMax)} mm`;
    return `${fmt(rawMin)}–${fmt(rawMax)} mm`;
  }
  if (hasMin && !hasMax && rawMin > 0) {
    return `> ${fmt(rawMin)} mm`;
  }
  if (!hasMin && hasMax) {
    return `hasta ${fmt(rawMax)} mm`;
  }
  return "";
}

/**
 * Determina si existe al menos un aviso activo para el distrito (para el banner de Resumen).
 */
function buildActiveSummaryBanner(avisos) {
  const a24 = avisos.lluvias_24h;
  const n1 = avisos.nowcasting_1h_2h["1h"];
  const n2 = avisos.nowcasting_1h_2h["2h"];
  const qbr = avisos.activacion_quebradas;

  const has24 = a24.nivel_maximo >= 2;
  const hasNow = Math.max(n1.nivel_maximo || 0, n2.nivel_maximo || 0) >= 1;
  const hasQbr = qbr.nivel_maximo >= 2;

  if (!has24 && !hasNow && !hasQbr) {
    return null; // No mostrar banner si ningún aviso abarca al distrito
  }

  // Determinar severidad máxima (amarillo / naranja / rojo)
  const rank = { blanco: 0, amarillo: 1, naranja: 2, rojo: 3 };
  const badges = [
    has24 ? a24.badge : "blanco",
    hasNow ? (rank[n1.badge] >= rank[n2.badge] ? n1.badge : n2.badge) : "blanco",
    hasQbr ? qbr.badge : "blanco",
  ];
  const topBadge = badges.sort((a, b) => rank[b] - rank[a])[0] || "amarillo";

  // Construir título y subtítulo claros
  let title = "";
  const subParts = [];

  if (has24) {
    const shortMap = { 2: "Lluvias moderadas", 3: "Lluvias fuertes", 4: "Lluvias extremas" };
    title = `Alerta Nivel ${a24.nivel_maximo} · ${shortMap[a24.nivel_maximo] || "Lluvias"} (24h)`;
    if (a24.aviso_numero) subParts.push(a24.aviso_numero);
    if (a24.vigencia_fin) subParts.push(`Hasta ${a24.vigencia_fin}`);
  } else if (hasQbr) {
    title = `Alerta Nivel ${qbr.nivel_maximo} · Activación de quebradas`;
    if (qbr.aviso_numero) subParts.push(qbr.aviso_numero);
    if (qbr.vigencia_fin) subParts.push(`Hasta ${qbr.vigencia_fin}`);
  } else {
    const topNow = (n1.nivel_maximo || 0) >= (n2.nivel_maximo || 0) ? n1 : n2;
    const win = (n1.nivel_maximo || 0) >= (n2.nivel_maximo || 0) ? "1h" : "2h";
    const topNowMm = formatNowcastMmRange(topNow);
    title = `Aviso corto plazo (${win}) · ${topNow.categoria}`;
    subParts.push(topNow.vigencia_texto || `Válido hasta ${topNow.validez_peru} h`);
    if (topNowMm) subParts.push(`Est. ${topNowMm}`);
    subParts.push("Satélite GOES-19");
  }

  if (hasQbr && has24) {
    subParts.push(`Quebradas Nivel ${qbr.nivel_maximo}`);
  } else if (!hasQbr) {
    subParts.push("Sin aviso de quebradas");
  }

  if (hasNow && (has24 || hasQbr)) {
    const topNow = (n1.nivel_maximo || 0) >= (n2.nivel_maximo || 0) ? n1 : n2;
    const topNowMm = formatNowcastMmRange(topNow);
    subParts.push(`Corto plazo (GOES-19): ${topNow.categoria}${topNowMm ? ` · ${topNowMm}` : ""}`);
  }

  return {
    badge: topBadge,
    title,
    subtitle: subParts.join(" · "),
  };
}

/**
 * Construye la gráfica de barras mensual iniciando en Noviembre (+ líneas opcionales Normal y Niño 1998).
 * Adapta automáticamente sus ejes X e Y para que todas las barras, líneas y etiquetas entren
 * estrictamente dentro del recuadro sin salirse nunca del contenedor.
 */
function buildSeasonBarsSVG(items, opts = {}) {
  const { showNormal = false, showNino = false, activeIdx = null, reserveTopForMultiTip = false } = opts;

  const allVals = [];
  items.forEach((it) => {
    if (it.hasVal) allVals.push(Math.max(0, it.val));
    if (showNormal && it.normal !== null) allVals.push(Math.max(0, it.normal));
    if (showNino && it.nino !== null) allVals.push(Math.max(0, it.nino));
  });

  const dataMax = allVals.length ? Math.max(...allVals) : 0;
  // Escala dinámica del eje Y: siempre deja margen superior cómodo para que barras y líneas entren dentro
  const yMax = dataMax > 0 ? dataMax * 1.18 : 10;

  const hasRefs = showNormal || showNino;
  const W = 316;
  const padL = 14;
  const padR = hasRefs ? 64 : 14;
  // Reserva superior suficiente para que el tooltip vertical no tape las barras ni se corte
  const padT = reserveTopForMultiTip ? 74 : 46;
  const padB = 22;
  const plotH = 92;
  const H = padT + plotH + padB;
  const plotW = W - padL - padR;
  const n = Math.max(items.length, 1);

  const slotW = plotW / n;
  const xCenter = (i) => padL + (i + 0.5) * slotW;
  const clampY = (y) => Math.max(padT + 2, Math.min(padT + plotH, y));
  const yPos = (v) => clampY(padT + plotH - (Math.max(0, v) / yMax) * plotH);
  // Ancho de barra adaptable al eje X (funciona con 2, 4, 6 o 12 meses sin salirse ni chocarse)
  const barW = Math.min(34, Math.max(10, slotW * (n <= 3 ? 0.34 : n <= 6 ? 0.52 : 0.64)));
  const barRx = Math.min(7, barW / 2.6);
  const labelFontSize = n <= 6 ? 11 : n <= 9 ? 9.5 : 8.5;

  // Base horizontal line
  let svg = `
    <defs>
      <linearGradient id="senamhiBarGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#5AA5FF" />
        <stop offset="100%" stop-color="#2563EB" />
      </linearGradient>
      <linearGradient id="senamhiBarGradHover" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3B82F6" />
        <stop offset="100%" stop-color="#1D4ED8" />
      </linearGradient>
    </defs>
    <line x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${W - 10}" y2="${(padT + plotH).toFixed(1)}"
          stroke="rgba(120, 113, 108, 0.28)" stroke-width="1.2" />
  `;

  // Optional reference lines (clamped strictly inside plot area + non-overlapping right labels)
  const refLabelY = {};
  function computeRefPts(key) {
    const pts = [];
    items.forEach((it, i) => {
      if (it[key] !== null) pts.push({ x: xCenter(i), y: yPos(it[key]), v: it[key] });
    });
    return pts;
  }

  const normPts = showNormal ? computeRefPts("normal") : [];
  const ninoPts = showNino ? computeRefPts("nino") : [];

  if (normPts.length) refLabelY.normal = normPts[normPts.length - 1].y;
  if (ninoPts.length) refLabelY.nino = ninoPts[ninoPts.length - 1].y;
  // Evitar solape entre etiquetas "Normal" y "Niño 1998" a la derecha
  if (refLabelY.normal !== undefined && refLabelY.nino !== undefined) {
    if (Math.abs(refLabelY.normal - refLabelY.nino) < 12) {
      if (refLabelY.nino <= refLabelY.normal) {
        refLabelY.nino = Math.max(padT + 6, refLabelY.nino - 6);
        refLabelY.normal = Math.min(padT + plotH - 2, refLabelY.normal + 6);
      } else {
        refLabelY.normal = Math.max(padT + 6, refLabelY.normal - 6);
        refLabelY.nino = Math.min(padT + plotH - 2, refLabelY.nino + 6);
      }
    }
  }

  function drawRefLine(pts, labelY, color, dashed, labelText) {
    if (!pts.length) return "";
    const yFirst = pts[0].y;
    const yLast = pts[pts.length - 1].y;
    let pathD = `M${padL},${yFirst.toFixed(1)} `;
    pts.forEach((p) => { pathD += `L${p.x.toFixed(1)},${p.y.toFixed(1)} `; });
    pathD += `L${(W - padR + 4).toFixed(1)},${yLast.toFixed(1)}`;

    const dash = dashed ? 'stroke-dasharray="4 3"' : "";
    const dots = pts
      .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="${color}" stroke="#fff" stroke-width="1" />`)
      .join("");
    return `
      <path d="${pathD}" fill="none" stroke="${color}" stroke-width="1.8" ${dash} stroke-linecap="round" stroke-linejoin="round" opacity="0.92" />
      ${dots}
      <text x="${(W - padR + 8).toFixed(1)}" y="${(labelY + 3.2).toFixed(1)}" font-size="9.2" font-weight="700" fill="${escapeHtml(color)}">${escapeHtml(labelText)}</text>
    `;
  }

  // Bars (clamped strictly inside [padT, padT + plotH])
  let barsSvg = "";
  items.forEach((it, i) => {
    const cx = xCenter(i);
    const rawY = yPos(it.val);
    const bh = it.val > 0 ? Math.min(plotH - 2, Math.max(6, padT + plotH - rawY)) : 4;
    const yDraw = padT + plotH - bh;
    const isAct = activeIdx === i;
    const fill = isAct ? "url(#senamhiBarGradHover)" : "url(#senamhiBarGrad)";
    const op = it.hasVal ? (isAct ? "1" : "0.92") : "0.35";

    barsSvg += `
      <rect class="senamhi-month-bar" data-idx="${i}"
            x="${(cx - barW / 2).toFixed(1)}" y="${yDraw.toFixed(1)}"
            width="${barW.toFixed(1)}" height="${bh.toFixed(1)}"
            rx="${barRx.toFixed(1)}" fill="${fill}" fill-opacity="${op}" style="cursor:pointer" />
      <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle"
            font-size="${labelFontSize}" font-weight="${isAct ? "800" : "700"}" fill="${isAct ? "#1c1917" : "#57534e"}">${escapeHtml(it.label)}</text>
    `;
  });

  svg += barsSvg;

  if (showNormal) {
    svg += drawRefLine(normPts, refLabelY.normal, "#64748b", true, "Normal");
  }
  if (showNino) {
    svg += drawRefLine(ninoPts, refLabelY.nino, "#d97706", false, "Niño 1998");
  }

  // Hit areas for effortless hover/tap
  items.forEach((_, i) => {
    svg += `<rect class="senamhi-bar-hit" data-idx="${i}" x="${(padL + i * slotW).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH + 22}" fill="transparent" style="cursor:pointer" />`;
  });

  return {
    svg: `<svg class="senamhi-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Lluvia acumulada mensual en milímetros">${svg}</svg>`,
    getTipStyle: (i) => {
      // Mantiene el tooltip siempre dentro del recuadro (izquierda, centro o derecha)
      const pct = (xCenter(i) / W) * 100;
      if (pct < 32) return "left: 10px; transform: translateX(0);";
      if (pct > 68) return "left: calc(100% - 10px); transform: translateX(-100%);";
      return `left: ${pct.toFixed(1)}%; transform: translateX(-50%);`;
    },
  };
}

/**
 * Renderiza el bloque Monitoreo SENAMHI v2 (3 pestañas) dentro de `container`.
 */
export function renderSenamhiClima(
  container,
  distritoData,
  actualizadoEn = "",
  mapaAviso24h = null,
  allDistritos = null
) {
  if (!container || !distritoData) return;

  const avisos = distritoData.avisos;
  const est = distritoData.estacion_referencia;
  const mensual = est.mensual;
  const seasonItems = getSeasonMonthsFromNov(mensual);

  const state = {
    activeTab: "resumen", // "resumen" | "avisos" | "estacion"
    nowcastWindow: "1h",  // "1h" | "2h"
    showNormal: Boolean(mensual.tiene_normal),
    showNino: Boolean(mensual.tiene_nino_97_98),
    hoverIdx: null,
  };

  function buildTooltipHTML(idx, includeRefs) {
    const it = seasonItems[idx];
    if (!it) return "";
    const valStr = it.hasVal ? `${it.val.toFixed(1)} mm` : "Sin dato";
    let rows = `
      <div class="senamhi-tip-title">${escapeHtml(it.label)} ${escapeHtml(String(it.anio || 2026))}</div>
      <div class="senamhi-tip-row">
        <span class="senamhi-tip-label"><span class="senamhi-tip-dot" style="background:#2563eb"></span>Lluvia mes</span>
        <span class="senamhi-tip-val senamhi-tip-val--bar">${escapeHtml(valStr)}</span>
      </div>
    `;
    if (includeRefs) {
      if (state.showNormal && it.normal !== null) {
        rows += `
          <div class="senamhi-tip-row">
            <span class="senamhi-tip-label"><span class="senamhi-tip-dot" style="background:#64748b"></span>Normal</span>
            <span class="senamhi-tip-val senamhi-tip-val--normal">${it.normal.toFixed(1)} mm</span>
          </div>
        `;
      }
      if (state.showNino && it.nino !== null) {
        rows += `
          <div class="senamhi-tip-row">
            <span class="senamhi-tip-label"><span class="senamhi-tip-dot" style="background:#d97706"></span>Niño 1998</span>
            <span class="senamhi-tip-val senamhi-tip-val--nino">${it.nino.toFixed(1)} mm</span>
          </div>
        `;
      }
    }
    return rows;
  }

const FULL_MONTH_NAMES_ES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

function getCurrentMonthRainfall(mensual) {
  const now = new Date();
  const year = now.getFullYear();
  const monthIdx = now.getMonth();
  const monthName = FULL_MONTH_NAMES_ES[monthIdx] || "Mes actual";
  const yearArr = mensual[`precipitacion_${year}_mm`];
  const fallbackArr = year === 2026 ? mensual.precipitacion_2026_mm : null;
  const arr = Array.isArray(yearArr) ? yearArr : (Array.isArray(fallbackArr) ? fallbackArr : []);
  const rawVal = arr[monthIdx];
  const hasVal = typeof rawVal === "number" && !Number.isNaN(rawVal);
  return {
    monthName,
    valText: hasVal ? `${rawVal.toFixed(1)} mm` : "0.0 mm",
  };
}

function formatStationCutoff(ultimaActualizacion, subTypeId) {
  const raw = String(ultimaActualizacion || "").trim();
  if (!raw) return "";
  // Automática: "26/12/2026 16:00" o "2026-12-26 16:00" -> "Corte 26/12 · 16:00"
  const mDmy = raw.match(/(\d{2})\/(\d{2})\/\d{4}\s+(\d{2}:\d{2})/);
  if (mDmy) {
    return `Corte ${mDmy[1]}/${mDmy[2]} · ${mDmy[3]}`;
  }
  const mYmdTime = raw.match(/\d{4}-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
  if (mYmdTime) {
    return `Corte ${mYmdTime[2]}/${mYmdTime[1]} · ${mYmdTime[3]}`;
  }
  // Convencional diaria: "2026-12-25" -> "Dato diario 25/12"
  const mYmd = raw.match(/\d{4}-(\d{2})-(\d{2})/);
  if (mYmd) {
    return subTypeId === "A"
      ? `Corte ${mYmd[2]}/${mYmd[1]}`
      : `Dato diario ${mYmd[2]}/${mYmd[1]}`;
  }
  return `Corte ${raw}`;
}

function renderResumenBody() {
    const banner = buildActiveSummaryBanner(avisos);
    const currentMonthRain = getCurrentMonthRainfall(mensual);
    const stationCutoff = formatStationCutoff(est.ultima_actualizacion, est.subTypeId);

    return `
      ${
        banner
          ? `
        <div class="senamhi-alert-banner senamhi-alert-banner--${escapeHtml(banner.badge)}" data-goto-tab="avisos" role="button" tabindex="0" title="Ver detalle de pronóstico">
          <div class="senamhi-alert-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2" />
              <path d="M8 19v2M12 19v2M16 19v2" />
            </svg>
          </div>
          <div class="senamhi-alert-body">
            <p class="senamhi-alert-title">${escapeHtml(banner.title)}</p>
            <p class="senamhi-alert-sub">${escapeHtml(banner.subtitle)}</p>
          </div>
        </div>
      `
          : ""
      }

      <div class="senamhi-resumen-station-row">
        <svg class="senamhi-pin-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
          <circle cx="12" cy="10" r="3"/>
        </svg>
        <div class="senamhi-resumen-station-text">
          <p class="senamhi-station-name">Estación ${escapeHtml(titleCase(est.nombre))}</p>
          ${
            stationCutoff
              ? `<p class="senamhi-station-cutoff">${escapeHtml(stationCutoff)}</p>`
              : ""
          }
        </div>
      </div>

      <div class="senamhi-resumen-metrics">
        <div class="senamhi-rain-pill senamhi-rain-pill--card">
          <div class="senamhi-rain-pill-label">Lluvia últimas 24h</div>
          <div class="senamhi-rain-pill-val">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>
            </svg>
            ${Number(est.precipitacion_24h_mm).toFixed(1)} mm
          </div>
        </div>

        <div class="senamhi-rain-pill senamhi-rain-pill--card senamhi-rain-pill--monthly">
          <div class="senamhi-rain-pill-label">Lluvia mensual (${escapeHtml(currentMonthRain.monthName)})</div>
          <div class="senamhi-rain-pill-val">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>
            </svg>
            ${escapeHtml(currentMonthRain.valText)}
          </div>
        </div>
      </div>
    `;
  }

  function formatVigenciaHasta(vigenciaFinStr, avisoNumero) {
    // Convierte "14 dic · 12:01 h" + "Aviso N° 347-2026" -> "Vigencia hasta mañana 12:01 - Aviso N° 347"
    const cleanNum = String(avisoNumero || "").replace(/-\d{4}$/, "").trim();
    const numSuffix = cleanNum ? ` - ${cleanNum}` : "";
    if (!vigenciaFinStr) {
      return `Vigencia 24 h${numSuffix}`;
    }
    const m = String(vigenciaFinStr).match(/(\d{1,2})\s+([a-záéíóú]+)\s*·\s*(\d{2}:\d{2})/i);
    if (!m) {
      return `Vigencia hasta ${vigenciaFinStr}${numSuffix}`;
    }
    const dayNum = parseInt(m[1], 10);
    const monStr = m[2].toLowerCase();
    const hhmm = m[3];
    const monIdxMap = { ene: 0, feb: 1, mar: 2, abr: 3, may: 4, jun: 5, jul: 6, ago: 7, set: 8, sep: 8, oct: 9, nov: 10, dic: 11 };
    const now = new Date();
    const todayD = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const targetMon = monIdxMap[monStr];
    let dayLabel = `${m[1]} ${monStr}`;
    if (targetMon !== undefined) {
      let targetYear = now.getFullYear();
      if (now.getMonth() === 11 && targetMon === 0) targetYear += 1;
      const targetD = new Date(targetYear, targetMon, dayNum);
      const diffDays = Math.round((targetD - todayD) / 86400000);
      if (diffDays === 0) dayLabel = "hoy";
      else if (diffDays === 1) dayLabel = "mañana";
    }
    return `Vigencia hasta ${dayLabel} ${hhmm}${numSuffix}`;
  }

  function renderAvisosBody() {
    const a24 = avisos.lluvias_24h;
    const nowc = avisos.nowcasting_1h_2h[state.nowcastWindow];
    const qbr = avisos.activacion_quebradas;

    const pillClass = (b) => (b === "blanco" ? "ok" : b);
    const color24 = pillClass(a24.badge);
    const colorNow = pillClass(nowc.badge);
    const colorQbr = pillClass(qbr.badge);

    // Categorías combinadas con " / " cuando coexisten varios niveles en distintas zonas del distrito
    const map24 = { 2: "MODERADA", 3: "FUERTE", 4: "EXTREMA" };
    const lvls24 = Array.from(
      new Set((a24.cobertura_territorio || []).map((c) => Number(c.nivel)).filter((n) => n >= 2))
    ).sort((a, b) => a - b);
    const cat24 = lvls24.length > 0
      ? lvls24.map((n) => map24[n]).filter(Boolean).join(" / ")
      : (map24[a24.nivel_maximo] || "SIN AVISO");

    // Pronóstico lluvias a corto plazo: "Sin lluvias" o "Probable lluvia moderada / fuerte / extrema"
    const mapNow = { 1: "moderada", 2: "fuerte", 3: "extrema" };
    const lvlsNow = Array.from(
      new Set((nowc.cobertura_territorio || []).map((c) => Number(c.nivel)).filter((n) => n >= 1))
    ).sort((a, b) => a - b);
    const catNow = lvlsNow.length > 0
      ? `Probable lluvia ${lvlsNow.map((n) => mapNow[n]).filter(Boolean).join(" / ")}`
      : (mapNow[nowc.nivel_maximo] ? `Probable lluvia ${mapNow[nowc.nivel_maximo]}` : "Sin lluvias");

    // Categoría de activación de quebradas (SIN AVISO, MODERADO, FUERTE, EXTREMO)
    const mapQbr = { 2: "MODERADO", 3: "FUERTE", 4: "EXTREMO" };
    const catQbr = mapQbr[qbr.nivel_maximo] || "SIN AVISO";

    const clockSvg = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M12 7v5l3.2 2" />
      </svg>
    `;

    const satSvg = `
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M13 7 9 3 5 7l4 4" />
        <path d="m17 11 4 4-4 4-4-4" />
        <path d="m8 12 4 4 6-6-4-4Z" />
        <path d="M4 15a5 5 0 0 0 5 5" />
      </svg>
    `;

    const vig24 = formatVigenciaHasta(a24.vigencia_fin, a24.aviso_numero);
    const vigNow = String(nowc.vigencia_texto || `Válido hasta ${nowc.validez_peru} h`).replace(/^Vigente:\s*/i, "Vigencia ");
    const nowcSource = String(nowc.fuente || "Satélite GOES-19 (SENAMHI)").trim();
    const nowcMmRange = formatNowcastMmRange(nowc);
    const vigQbr = formatVigenciaHasta(qbr.vigencia_fin, qbr.aviso_numero);
    const intensityMapSvg = buildAviso24hIntensityMapSVG(mapaAviso24h, allDistritos);

    return `
      <div class="senamhi-avisos-stack">
        <!-- 1. Lluvias 24 horas + Mapa estático de intensidad departamental -->
        <div class="senamhi-aviso-card senamhi-aviso-card--${escapeHtml(color24)}">
          <h4 class="senamhi-aviso-heading">Lluvias 24 horas</h4>
          <div class="senamhi-aviso-center-cat">${escapeHtml(cat24)}</div>

          <div class="senamhi-map-block">
            <p class="senamhi-map-subtitle">Mapa de Intensidad</p>
            <div class="senamhi-map-frame">
              ${intensityMapSvg}
            </div>
            <div class="senamhi-map-legend" aria-label="Leyenda de niveles de intensidad">
              <span class="senamhi-map-legend-item">
                <span class="senamhi-map-swatch senamhi-map-swatch--mod" aria-hidden="true"></span>
                Moderada
              </span>
              <span class="senamhi-map-legend-item">
                <span class="senamhi-map-swatch senamhi-map-swatch--fue" aria-hidden="true"></span>
                Fuerte
              </span>
              <span class="senamhi-map-legend-item">
                <span class="senamhi-map-swatch senamhi-map-swatch--ext" aria-hidden="true"></span>
                Extrema
              </span>
            </div>
          </div>

          <p class="senamhi-aviso-vigencia">${clockSvg}<span>${escapeHtml(vig24)}</span></p>
        </div>

        <!-- 2. Pronóstico lluvias a corto plazo 1h / 2h -->
        <div class="senamhi-aviso-card senamhi-aviso-card--${escapeHtml(colorNow)}">
          <div class="senamhi-aviso-title-group">
            <h4 class="senamhi-aviso-heading">Pronóstico lluvias a corto plazo</h4>
            <p class="senamhi-aviso-source">${satSvg}<span>${escapeHtml(nowcSource)}</span></p>
          </div>
          <div class="senamhi-nowcast-mid">
            <div class="senamhi-mini-toggle" role="tablist" aria-label="Ventana de 1 o 2 horas">
              <button type="button" class="senamhi-mini-btn ${state.nowcastWindow === "1h" ? "active" : ""}" data-nowcast="1h">1h</button>
              <button type="button" class="senamhi-mini-btn ${state.nowcastWindow === "2h" ? "active" : ""}" data-nowcast="2h">2h</button>
            </div>
            <div class="senamhi-nowcast-status">
              <div class="senamhi-nowcast-cat">${escapeHtml(catNow)}</div>
              ${
                nowcMmRange
                  ? `<div class="senamhi-nowcast-mm">Estimado: ${escapeHtml(nowcMmRange)}</div>`
                  : ""
              }
            </div>
          </div>
          <p class="senamhi-aviso-vigencia">${clockSvg}<span>${escapeHtml(vigNow)}</span></p>
        </div>

        <!-- 3. Activación de quebradas -->
        <div class="senamhi-aviso-card senamhi-aviso-card--${escapeHtml(colorQbr)}">
          <h4 class="senamhi-aviso-heading">Activación de quebradas</h4>
          <div class="senamhi-aviso-center-cat">${escapeHtml(catQbr)}</div>
          <p class="senamhi-aviso-vigencia">${clockSvg}<span>${escapeHtml(vigQbr)}</span></p>
        </div>

        <p class="senamhi-avisos-footnote">
          <strong>Nota SENAMHI:</strong> Los avisos son referenciales y pueden presentarse solo en determinados sectores del distrito, sin abarcar necesariamente toda su extensión territorial.
        </p>
      </div>
    `;
  }

  function renderEstacionBody() {
    const hasNorm = Boolean(mensual.tiene_normal);
    const hasNino = Boolean(mensual.tiene_nino_97_98);
    const hasAnyRef = hasNorm || hasNino;
    const activeRefCount = (hasNorm && state.showNormal ? 1 : 0) + (hasNino && state.showNino ? 1 : 0);

    const chart = buildSeasonBarsSVG(seasonItems, {
      showNormal: hasNorm && state.showNormal,
      showNino: hasNino && state.showNino,
      activeIdx: state.hoverIdx,
      reserveTopForMultiTip: activeRefCount > 0,
    });
    const tipVisible = state.hoverIdx !== null;
    const tipStyle = tipVisible ? chart.getTipStyle(state.hoverIdx) : "";
    const tipHtml = tipVisible ? buildTooltipHTML(state.hoverIdx, true) : "";

    return `
      <div class="senamhi-station-bar">
        <div class="senamhi-station-left senamhi-station-left--top">
          <svg class="senamhi-pin-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
          <div>
            <p class="senamhi-station-name">Estación ${escapeHtml(titleCase(est.nombre))}</p>
            <p class="senamhi-station-meta">A ${Number(est.distancia_capital_km ?? est.distancia_km).toFixed(1)} km de la capital distrital (${escapeHtml(titleCase(est.capital_distrital || distritoData.distrito))})</p>
          </div>
        </div>
        <div class="senamhi-rain-pill">
          <div class="senamhi-rain-pill-label">Lluvia últimas 24h</div>
          <div class="senamhi-rain-pill-val">${Number(est.precipitacion_24h_mm).toFixed(1)} mm</div>
        </div>
      </div>

      <p class="senamhi-chart-section-title">Lluvia acumulada mensual (mm)</p>

      ${
        hasAnyRef
          ? `
        <div class="senamhi-ref-chips">
          ${
            hasNorm
              ? `
            <button type="button" class="senamhi-ref-chip ${state.showNormal ? "active-normal" : ""}" data-ref="normal">
              <span class="senamhi-swatch-dots">•••</span>
              Normal
            </button>
          `
              : ""
          }
          ${
            hasNino
              ? `
            <button type="button" class="senamhi-ref-chip ${state.showNino ? "active-nino" : ""}" data-ref="nino">
              <span class="senamhi-swatch-line"></span>
              Niño 1998
            </button>
          `
              : ""
          }
        </div>
      `
          : ""
      }

      <div class="senamhi-chart-box">
        <div class="senamhi-float-tip ${tipVisible ? "visible" : ""}" id="senamhi-tip" style="${tipStyle}">
          ${tipHtml}
        </div>
        ${chart.svg}
        <div class="senamhi-chart-footer">
          <span>Estación de referencia más cercana</span>
          <span>${escapeHtml(est.ultima_actualizacion || "")}</span>
        </div>
      </div>
      ${
        !hasAnyRef
          ? `<p class="senamhi-station-meta" style="margin-top:8px; padding:0 4px;">Esta estación en tiempo real aún no cuenta con serie histórica Normal ni El Niño 97–98 en SENAMHI.</p>`
          : ""
      }
    `;
  }

  function paint() {
    let bodyHtml = "";
    if (state.activeTab === "resumen") bodyHtml = renderResumenBody();
    else if (state.activeTab === "avisos") bodyHtml = renderAvisosBody();
    else bodyHtml = renderEstacionBody();

    container.innerHTML = `
      <section class="senamhi-wrapper" aria-label="Monitoreo SENAMHI">
        <div class="senamhi-shell">
          <div class="senamhi-header">
            <h3 class="senamhi-title">Monitoreo SENAMHI</h3>
            <span class="senamhi-updated-pill">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              ${escapeHtml(formatActShort(actualizadoEn))}
            </span>
          </div>

          <div class="senamhi-tabs" role="tablist" aria-label="Vistas de monitoreo SENAMHI">
            <button type="button" role="tab" class="senamhi-tab-btn ${state.activeTab === "resumen" ? "active" : ""}" data-tab="resumen">Resumen</button>
            <button type="button" role="tab" class="senamhi-tab-btn ${state.activeTab === "avisos" ? "active" : ""}" data-tab="avisos">Pronóstico</button>
            <button type="button" role="tab" class="senamhi-tab-btn ${state.activeTab === "estacion" ? "active" : ""}" data-tab="estacion">Estación</button>
          </div>

          <div class="senamhi-tab-panel">
            ${bodyHtml}
          </div>
        </div>
      </section>
    `;

    // Pestañas principales
    container.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.getAttribute("data-tab");
        state.hoverIdx = null;
        paint();
      });
    });

    // Click en el banner de alerta lleva a Avisos
    const bannerEl = container.querySelector("[data-goto-tab]");
    if (bannerEl) {
      bannerEl.addEventListener("click", () => {
        state.activeTab = bannerEl.getAttribute("data-goto-tab");
        state.hoverIdx = null;
        paint();
      });
    }

    // Selector 1h / 2h en Avisos
    container.querySelectorAll("[data-nowcast]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.nowcastWindow = btn.getAttribute("data-nowcast");
        paint();
      });
    });

    // Filtros Normal / Niño 1998 en Estación
    container.querySelectorAll("[data-ref]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ref = btn.getAttribute("data-ref");
        if (ref === "normal") state.showNormal = !state.showNormal;
        if (ref === "nino") state.showNino = !state.showNino;
        paint();
      });
    });

    // Hover y tap en las barras mensuales
    const chartBox = container.querySelector(".senamhi-chart-box");
    const tipEl = container.querySelector("#senamhi-tip");
    if (chartBox && tipEl) {
      const includeRefs = state.activeTab === "estacion";
      const showNormal = includeRefs && mensual.tiene_normal && state.showNormal;
      const showNino = includeRefs && mensual.tiene_nino_97_98 && state.showNino;
      const chartHelper = buildSeasonBarsSVG(seasonItems, {
        showNormal,
        showNino,
        reserveTopForMultiTip: includeRefs && (showNormal || showNino),
      });

      container.querySelectorAll(".senamhi-bar-hit").forEach((hit) => {
        const idx = Number(hit.getAttribute("data-idx"));
        const showTip = () => {
          state.hoverIdx = idx;
          tipEl.innerHTML = buildTooltipHTML(idx, includeRefs);
          tipEl.setAttribute("style", chartHelper.getTipStyle(idx));
          tipEl.classList.add("visible");
        };
        hit.addEventListener("mouseenter", showTip);
        hit.addEventListener("click", showTip);
      });

      chartBox.addEventListener("mouseleave", () => {
        state.hoverIdx = null;
        tipEl.classList.remove("visible");
      });
    }
  }

  paint();
}
