import type {
  FunnelStage,
  LeadStatus,
  Objection,
  RecommendedAction,
  Temperature,
  EffectiveTemperature,
} from "@/lib/leads/taxonomy";

export type LeadKind = "medico" | "clinica" | "desconhecido" | "outro";
export type LeadSource = "whatsapp" | "planilha" | "manual" | "ambos";
export type MessageDirection = "in" | "out";

export type MessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "other";

/** Ver `respostaEfetiva()` em leads-shared.ts e a migração 0029. */
export const TIPOS_RESPOSTA = ["automatica", "humana", "nunca_respondeu"] as const;
export type TipoResposta = (typeof TIPOS_RESPOSTA)[number];

export type Lead = {
  id: string;
  phone_key: string;
  phone_e164: string;
  wa_jid: string | null;
  display_name: string | null;
  sheet_name: string | null;
  clinic_name: string | null;
  specialty: string | null;
  city: string | null;
  uf: string | null;
  /** Só o handle, sem @ e sem link — vem da planilha (0015). */
  instagram: string | null;
  /** O dono escolheu o @ na ficha; a planilha não o troca. Nulo = veio da planilha. */
  instagram_escolhido_em?: string | null;
  /**
   * O dono marcou que não achou o Instagram (0026). Um @ salvo depois vence.
   * Opcional para não quebrar antes da migração rodar.
   */
  instagram_nao_encontrado_em?: string | null;
  /**
   * Tipo de resposta marcado pelo dono (0029), por cima da regra dos chips
   * "Resposta automática" e "Nunca respondeu". Nulo = segue a regra.
   * Opcional para não quebrar antes da migração rodar.
   */
  resposta_manual?: TipoResposta | null;
  /**
   * Quando o dono marcou que mandou mensagem pelo direct (0016).
   *
   * Manual porque envio pelo Instagram não volta em sincronização nenhuma —
   * ao contrário do WhatsApp, que atualiza `last_outbound_at` sozinho.
   */
  instagram_sent_at: string | null;
  /**
   * O WhatsApp respondeu que este telefone tem conta? (0020)
   * Nulo = não verificado. Opcional para não quebrar antes da migração rodar.
   */
  whatsapp_existe?: boolean | null;
  whatsapp_verificado_em?: string | null;
  /**
   * Quando o dono marcou que o telefone é de outra pessoa (0035). Marcado, o
   * lead conta como sem WhatsApp. Opcional para não quebrar antes da migração.
   */
  numero_errado_em?: string | null;
  /** Decisão do dono sobre celular e Instagram de média confiança (0040). */
  validacao_celular?: "aprovado" | "rejeitado" | null;
  validacao_instagram?: "aprovado" | "rejeitado" | null;
  validado_em?: string | null;
  /** Por que o dono descartou o lead (0035). */
  motivo_descarte?: string | null;
  /**
   * O dono chamou o lead fora do WhatsApp do Radar: outro celular, ligação
   * (0036). Conta como mensagem nossa para a fila e para a cadência.
   */
  contato_fora_em?: string | null;
  /** O dono marcou "Segui no Instagram" (0036): conta no limite de follows do dia. */
  instagram_seguido_em?: string | null;
  /**
   * A conta do lead não aceita direct (só de quem ela segue, ou mensagens
   * fechadas). Marcado pelo dono (0045); tira o lead da fila do Instagram.
   * Opcional para não quebrar antes da migração.
   */
  instagram_dm_bloqueada_em?: string | null;
  /**
   * Chaves de telefone que o lead já usou (0031). "Trocar telefone" e a
   * coluna "Telefone anterior" da planilha põem o número velho aqui.
   * Opcionais para não quebrar antes da migração rodar.
   */
  telefones_anteriores?: string[] | null;
  /** Onde o médico foi achado: catálogo, Doctoralia, site (0031). */
  perfil_url?: string | null;
  crm?: string | null;
  rqe?: string | null;
  lead_kind: LeadKind;
  source: LeadSource;
  /** Marcado pelo dono. Prevalece sobre a derivação da agenda. Nulo = derivar. */
  status: LeadStatus | null;
  is_group: boolean;
  notes: string | null;
  extra: Record<string, unknown>;
  first_seen_at: string | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  /** Marcado pelo dono. Prevalece sobre a leitura da IA. Nulo = seguir a IA. */
  temperature_manual: EffectiveTemperature | null;
  needs_analysis: boolean;
  /** Data de retomada: até ela, fora do pitch; no dia, volta à Fila do dia. */
  snoozed_until: string | null;
  /** Próxima ação, responsável e observação curta (0041). */
  proxima_acao?: string | null;
  responsavel?: string | null;
  obs_curta?: string | null;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

export type WaMessage = {
  id: string;
  lead_id: string;
  provider: string;
  provider_message_id: string;
  chat_id: string | null;
  direction: MessageDirection;
  message_type: MessageType;
  body: string | null;
  caption: string | null;
  media_url: string | null;
  media_mime: string | null;
  sent_at: string;
  /** Só mensagens nossas do WhatsApp (0039). Ausente antes da migração. */
  status?: "pendente" | "enviada" | "entregue" | "lida" | "falhou" | null;
};

export type LeadAnalysis = {
  id: string;
  lead_id: string;
  version: number;
  content_hash: string;
  prompt_version: number;
  stage: FunnelStage;
  temperature: Temperature;
  intent: string | null;
  summary: string | null;
  objections: Objection[];
  equipment_interest: string[];
  equip_id: string | null;
  specialty: string | null;
  days_since_last_contact: number | null;
  is_existing_customer: boolean | null;
  recommended_action: RecommendedAction | null;
  draft_message: string | null;
  rationale: string | null;
  confidence: number | null;
  priority_score: number | null;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cost_usd: number | null;
  created_at: string;
};

/** Uma linha da caixa de entrada: o lead + a análise mais recente dele. */
/** Agregado de locações por lead, vindo da view wa_lead_rentals (0014). */
export type LeadRentals = {
  lead_id: string;
  total: number;
  ultima: string | null;
  primeira: string | null;
  total_brl: number | null;
};

export type LeadInboxRow = {
  lead: Lead;
  analysis: LeadAnalysis | null;
  lastMessage: Pick<WaMessage, "body" | "direction" | "message_type" | "sent_at"> | null;
  /** Agregado da agenda. Nulo quando o lead nunca alugou. */
  rentals: LeadRentals | null;
  priority: number;
  /**
   * A última mensagem é dele e parece robô da clínica (saudação, ausência,
   * menu). Calculado no servidor com o texto inteiro, antes de a lista cortar
   * a prévia — ver `pareceRespostaAutomatica()`.
   */
  respostaAutomatica?: boolean;
  /**
   * A última mensagem DELE (não a última da conversa) é de gente, pela regra
   * de texto. Só vem quando a última da conversa é nossa e ele respondeu nos
   * últimos 30 dias; serve à fila para saber que ele respondeu antes da nossa
   * resposta (#192). Ausente quando não foi buscada.
   */
  ultimaDeleHumana?: boolean;
};

/** Uma locação já registrada na agenda, ligada a este lead. */
export type LeadRental = {
  id: string;
  date: string;
  equipmentName: string | null;
  price: number | null;
  specialty: string | null;
  notes: string | null;
};

export type LeadDetail = {
  lead: Lead;
  messages: WaMessage[];
  analysis: LeadAnalysis | null;
  rentals: LeadRental[];
};
