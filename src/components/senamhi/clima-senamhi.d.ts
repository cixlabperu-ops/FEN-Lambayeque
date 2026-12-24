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
  zona_horaria?: string;
  fuentes?: string[];
  total_distritos?: number;
  total_estaciones_referencia?: number;
  distritos: SenamhiDistritoData[];
}

export function renderSenamhiClima(
  container: HTMLElement,
  distritoData: SenamhiDistritoData,
  actualizadoEn?: string
): void;
