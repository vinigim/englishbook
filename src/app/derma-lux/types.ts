export type Equipment = {
  id: string;
  name: string;
  use: string | null;
  color: string;
};

export type Rental = {
  id: string;
  client: string;
  address: string;
  phone: string | null;
  equip_id: string | null;
  date: string; // yyyy-mm-dd
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  price: number | null;
  freight_price: number | null;
  technique_price: number | null;
  notes: string | null;
  specialty: string | null;
  tips_used: string | null;
  sterilized: boolean | null;
  specialized_technique: boolean | null;
  /** Resfriador Freddo junto com o laser (0028). */
  freddo: boolean | null;
  freddo_price: number | null;
  /**
   * Cidade tirada do endereço no servidor ("Lins/SP"), para o histórico de
   * frete. Nula quando o endereço não traz uma cidade reconhecível.
   */
  city: string | null;
  /** Distância em linha reta da cidade até Penápolis, em km. Nula sem cidade. */
  distance_km: number | null;
  /** O lead do Radar que fez esta locação (0014). Nulo = não conciliado. */
  wa_lead_id: string | null;
};

export type BlockPeriod = "full" | "morning" | "afternoon";

// 'patient' = fechado com paciente (indisponível na Clínica e na Locação)
// 'locacao' = fechado para locação (indisponível só na Locação)
export type BlockReason = "patient" | "locacao";

export type Block = {
  id: string;
  equip_id: string | null;
  date: string; // yyyy-mm-dd
  period: BlockPeriod;
  reason: BlockReason;
  note: string | null;
};

/** Uma linha do histórico de uma locação (0038), gravada por gatilho no banco. */
export type HistoricoLocacao = {
  id: number;
  rental_id: string;
  acao: "criada" | "alterada" | "excluida";
  alterado_em: string;
  alterado_por_email: string | null;
  /** Na alteração, os campos que mudaram; `antes` e `depois` trazem só eles. */
  campos: string[];
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown> | null;
};
