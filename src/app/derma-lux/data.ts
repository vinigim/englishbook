import { createClient } from "@/lib/supabase/server";
import { cidadeDoEndereco, distanciaKm, resolverCidade } from "@/lib/geo/cidades";
import { cidadeConhecida } from "./shared";
import type {
  Block,
  BlockPeriod,
  BlockReason,
  Equipment,
  Rental,
} from "./types";

type RawRental = {
  id: string;
  client: string;
  address: string;
  phone: string | null;
  equip_id: string | null;
  date: string;
  start_time: string;
  end_time: string;
  price: number | string | null;
  freight_price: number | string | null;
  technique_price: number | string | null;
  notes: string | null;
  specialty: string | null;
  tips_used: string | null;
  sterilized: boolean | null;
  specialized_technique: boolean | null;
  freddo?: boolean | null;
  freddo_price?: number | string | null;
  wa_lead_id?: string | null;
  forma_pagamento?: string | null;
  status_pagamento?: string | null;
  pago_em?: string | null;
};

function toRental(r: RawRental): Rental {
  const cidade = cidadeDoEndereco(r.address, r.phone);
  return {
    id: r.id,
    client: r.client,
    address: r.address,
    phone: r.phone ?? null,
    equip_id: r.equip_id ?? null,
    date: r.date,
    start_time: String(r.start_time).slice(0, 5),
    end_time: String(r.end_time).slice(0, 5),
    price: r.price != null ? Number(r.price) : null,
    freight_price: r.freight_price != null ? Number(r.freight_price) : null,
    technique_price: r.technique_price != null ? Number(r.technique_price) : null,
    notes: r.notes ?? null,
    specialty: r.specialty ?? null,
    tips_used: r.tips_used ?? null,
    sterilized: r.sterilized ?? null,
    specialized_technique: r.specialized_technique ?? null,
    freddo: r.freddo ?? null,
    freddo_price: r.freddo_price != null ? Number(r.freddo_price) : null,
    city: cidade ? `${cidade.nome}/${cidade.uf}` : null,
    distance_km: null,
    wa_lead_id: r.wa_lead_id ?? null,
    forma_pagamento: (r.forma_pagamento ?? null) as Rental["forma_pagamento"],
    status_pagamento: (r.status_pagamento ?? null) as Rental["status_pagamento"],
    pago_em: r.pago_em ?? null,
  };
}

type RawBlock = {
  id: string;
  equip_id: string | null;
  date: string;
  period: string | null;
  reason: string | null;
  note: string | null;
};

function toBlock(b: RawBlock): Block {
  const period = (b.period ?? "full") as BlockPeriod;
  // Fechamentos antigos (sem motivo) valem como "locacao".
  const reason = (b.reason === "patient" ? "patient" : "locacao") as BlockReason;
  return {
    id: b.id,
    equip_id: b.equip_id ?? null,
    date: b.date,
    period: ["full", "morning", "afternoon"].includes(period) ? period : "full",
    reason,
    note: b.note ?? null,
  };
}

function tabelaNaoExiste(e: { code?: string; message: string }): boolean {
  return e.code === "42P01" || e.code === "PGRST205" || /does not exist|could not find the table/i.test(e.message);
}

export async function getDermaLuxData(): Promise<{
  equipment: Equipment[];
  rentals: Rental[];
  blocks: Block[];
}> {
  const supabase = await createClient();
  const [eqRes, rtRes, blRes] = await Promise.all([
    supabase.from("equipment").select("*").order("created_at", { ascending: true }),
    supabase.from("rentals").select("*"),
    supabase.from("blocks").select("*"),
  ]);

  // Erro de leitura não pode virar agenda vazia: com `data: null` a tela
  // mostrava 0 aluguéis e nada a receber como se fosse verdade. Melhor a tela
  // de erro, com "Tentar de novo". A única falha tolerada é a tabela blocks
  // ainda não existir (migração antiga não rodada).
  if (eqRes.error) throw new Error(`Não consegui ler os equipamentos: ${eqRes.error.message}`);
  if (rtRes.error) throw new Error(`Não consegui ler os aluguéis: ${rtRes.error.message}`);
  if (blRes.error && !tabelaNaoExiste(blRes.error)) {
    throw new Error(`Não consegui ler os fechamentos de agenda: ${blRes.error.message}`);
  }

  const equipment = (eqRes.data ?? []) as Equipment[];
  const rentals = ((rtRes.data ?? []) as RawRental[]).map(toRental);
  // "Hospital Pirajuí" não passa em `cidadeDoEndereco` (começa por
  // logradouro), mas a mesma cidade escrita em outro aluguel resolve.
  const conhecidas = [...new Set(rentals.map((r) => r.city).filter(Boolean))] as string[];
  for (const r of rentals) {
    if (!r.city) r.city = cidadeConhecida(r.address, conhecidas);
  }
  // Distância da base, para o roteiro do motorista. Linha reta: a estrada
  // costuma ser uns 20–30% maior.
  const base = resolverCidade("Penápolis", "SP");
  for (const r of rentals) {
    const m = r.city ? resolverCidade(r.city, null) : null;
    if (base && m) r.distance_km = Math.round(distanciaKm(base, m));
  }
  const blocks = ((blRes.data ?? []) as RawBlock[]).map(toBlock);
  return { equipment, rentals, blocks };
}
