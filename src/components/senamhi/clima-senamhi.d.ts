export interface SenamhiMapaAviso24h {
  viewBox?: string;
  aviso_numero?: string;
  fecha?: string;
  zonas?: Record<string, string>;
}

export interface SenamhiMapaLluviaActual {
  viewBox?: string;
  fuente?: string;
  fichero?: string;
  fecha_hora_peru?: string;
  fecha_ddmm?: string;
  hora_peru?: string;
  tiene_lluvia_region?: boolean;
  nivel_maximo_region?: number;
  zonas?: Record<string, string>;
}

export interface SenamhiDistritoData {
  ubigeo: string;
  distrito: string;
  capital_distrital?: string;
  provincia?: string;
  departamento?: string;
  centroide?: [number, number];
  avisos: Record<string, unknown>;
  estacion_referencia: Record<string, unknown>;
}

export interface SenamhiPayload {
  actualizado_en: string;
  ultimo_refresco_completo_utc?: string;
  zona_horaria?: string;
  fuentes?: string[];
  total_distritos?: number;
  total_estaciones_referencia?: number;
  mapa_aviso_24h?: SenamhiMapaAviso24h;
  mapa_lluvia_actual?: SenamhiMapaLluviaActual;
  distritos: SenamhiDistritoData[];
}

export function renderSenamhiClima(
  container: HTMLElement,
  distritoData: SenamhiDistritoData,
  actualizadoEn?: string,
  mapaAviso24h?: SenamhiMapaAviso24h,
  allDistritos?: SenamhiDistritoData[],
  mapaLluviaActual?: SenamhiMapaLluviaActual
): void;
