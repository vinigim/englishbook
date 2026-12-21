/**
 * Contrato único de provedor de WhatsApp.
 *
 * Existe para que a escolha do provedor seja uma troca de arquivo, não uma
 * reescrita: hoje é a Evolution API (não-oficial, QR Code), amanhã pode ser
 * Z-API, UazAPI ou a Cloud API oficial da Meta. Tudo que o resto do sistema
 * enxerga é `NormalizedMessage`.
 */

export type WaDirection = "in" | "out";

/**
 * Onde está uma mensagem NOSSA, pelos tiques do WhatsApp. Mensagem recebida
 * não tem status.
 *
 *  - pendente: relógio no celular, ainda não saiu
 *  - enviada:  um tique, o servidor do WhatsApp recebeu
 *  - entregue: dois tiques cinza, chegou no aparelho do lead
 *  - lida:     dois tiques azuis (ou áudio ouvido)
 *  - falhou:   o WhatsApp recusou o envio
 */
export type StatusEnvio = "pendente" | "enviada" | "entregue" | "lida" | "falhou";

/** Mudança de status de uma mensagem já gravada (evento "messages.update"). */
export type AtualizacaoStatus = {
  providerMessageId: string;
  status: StatusEnvio;
};

export type WaMessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "other";

/**
 * A forma comum que vai para o banco, venha de qual provedor vier.
 *
 * `phoneE164` é SEMPRE o interlocutor — nunca o número da empresa. Numa
 * mensagem que nós enviamos, é o destinatário; numa recebida, o remetente.
 * É isso que permite agrupar os dois lados na mesma conversa.
 */
export type NormalizedMessage = {
  providerMessageId: string;
  chatId: string;
  phoneE164: string;
  direction: WaDirection;
  type: WaMessageType;
  body: string | null;
  caption: string | null;
  /** Referência da mídia. Nunca baixamos o binário — ver nota de LGPD no README. */
  mediaUrl: string | null;
  mediaMime: string | null;
  pushName: string | null;
  isGroup: boolean;
  sentAt: string; // ISO
  /** Só em mensagem nossa, quando o provedor informa. */
  status?: StatusEnvio | null;
  raw: unknown;
};

export type WaChat = {
  chatId: string;
  /**
   * Nulo quando o chat é endereçado por LID e o provedor não expôs o telefone.
   * O `chatId` continua servindo para buscar o histórico; a identidade do lead
   * sai das mensagens, não daqui.
   */
  phoneE164: string | null;
  name: string | null;
  isGroup: boolean;
  lastMessageAt: string | null;
};

/**
 * Uma página de mensagens, com o que foi descartado à vista.
 *
 * `brutas` existe porque o fim dos dados tem que ser decidido pelo que o
 * provedor DEVOLVEU, não pelo que sobrou depois de normalizar. Olhando só o
 * que sobrou, uma página cheia de mensagens descartáveis parece fim da lista —
 * e a varredura para no começo, em silêncio.
 *
 * Os contadores de descarte existem porque adivinhar por que uma mensagem
 * sumiu custou caro neste projeto. Melhor o backfill dizer.
 */
/**
 * Mensagem que só tem LID: vira mensagem de verdade assim que o telefone
 * daquele LID for conhecido.
 *
 * O `resolver` é um closure de propósito. Mantém o formato bruto de cada
 * provedor fora deste contrato e evita que quem monta o mapa precise
 * reimplementar a normalização.
 */
export type PendingLidMessage = {
  lid: string;
  resolver: (phoneE164: string) => NormalizedMessage;
  /**
   * O bastante para o dono reconhecer a conversa na tela "Conversas não
   * identificadas" — data, lado e o texto, sem mídia.
   */
  resumo: {
    sentAt: string;
    fromMe: boolean;
    texto: string | null;
    pushName: string | null;
  };
};

export type MessagePage = {
  mensagens: NormalizedMessage[];
  /** Quantos registros o provedor devolveu, antes de qualquer filtro nosso. */
  brutas: number;
  /**
   * LID → telefone E.164, aprendido das chaves desta página.
   *
   * A Evolution grava a MESMA mensagem duas vezes: a cópia crua da
   * sincronização de histórico, só com o LID, e a cópia enriquecida do fluxo
   * ao vivo, essa com `remoteJidAlt`. Uma única cópia enriquecida basta para
   * recuperar a conversa inteira daquele contato.
   */
  lidMap: Record<string, string>;
  /** Só tinham LID. Guardadas para resolver depois, quando o mapa fechar. */
  pendentes: PendingLidMessage[];
  /** Descartadas por faltar id, JID ou qualquer coisa que o parser exija. */
  descartadasOutras: number;
};

/** Resultado do cruzamento de agenda que resolve LIDs. */
export type LidMapResult = {
  /** LID (só dígitos) → telefone E.164. Só casamentos inequívocos. */
  map: Record<string, string>;
  /** Nomes com homônimo único: viraram mapeamento. */
  unicos: number;
  /** Mesmo nome em mais de um telefone: descartados de propósito. */
  ambiguos: number;
  /** Contatos em LID sem nenhum homônimo do lado dos telefones. */
  semPar: number;
};

export type WaConnection = {
  connected: boolean;
  label: string;
};

export type WebhookRequest = {
  url: URL;
  headers: Headers;
  rawBody: string;
};

export interface WhatsAppProvider {
  readonly id: string;

  /**
   * Autentica o request do webhook. Provedores não-oficiais não assinam o
   * payload com HMAC, então isso é um segredo compartilhado — comparado em
   * tempo constante, porque a URL é pública e dá acesso de escrita.
   */
  verifyWebhook(req: WebhookRequest): boolean;

  /**
   * Id estável do evento, usado como PK em wa_webhook_events para garantir
   * idempotência. `null` significa "evento que não nos interessa, ignore".
   */
  eventId(payload: unknown): string | null;

  /** Um payload pode trazer de 0 a N mensagens. */
  normalizeInbound(payload: unknown): NormalizedMessage[];

  /**
   * Mudanças de status (tiques) que vieram no webhook. Opcional: provedor sem
   * isso só tem o status de quando a mensagem foi gravada.
   */
  statusUpdates?(payload: unknown): AtualizacaoStatus[];

  /**
   * As mensagens do mesmo payload que só têm LID e ficaram de fora de
   * `normalizeInbound`. O webhook as resolve com os vínculos manuais
   * (wa_lid_links); sem vínculo, continuam descartadas como antes.
   */
  pendentesInbound?(payload: unknown): PendingLidMessage[];

  listChats(opts?: { limit?: number }): Promise<WaChat[]>;

  fetchChatHistory(
    chatId: string,
    opts?: { limit?: number; before?: string },
  ): Promise<NormalizedMessage[]>;

  /**
   * Uma página de mensagens da instância inteira, da mais recente para a mais
   * antiga. É o que o backfill usa.
   *
   * Existe porque buscar conversa por conversa não é confiável: na Evolution
   * v2.3, o filtro por `remoteJid` do findMessages é anulado pela forma como a
   * cláusula é montada (um `{}` dentro de um `OR` casa com tudo no Prisma), e
   * toda chamada devolve as mensagens mais recentes da instância, não as do
   * chat pedido. Paginar sobre tudo evita depender desse filtro — e, de
   * quebra, resolve o JID de cada mensagem individualmente, que é o que
   * importa para identificar o lead.
   *
   * `page` começa em 1. Devolver menos que `pageSize` significa fim dos dados.
   */
  fetchMessagesPage(opts: {
    page: number;
    pageSize: number;
  }): Promise<MessagePage>;

  /**
   * Envia um texto pelo número conectado. Chamado só pelo servidor, a partir
   * de `enviarWhatsApp()` (src/lib/whatsapp/envio.ts), que é quem aplica a
   * trava anti-duplicado, o limite do dia e o registro de auditoria. Nada
   * mais deve chamar isto direto.
   *
   * `mensagem` é a própria mensagem enviada, normalizada, quando o provedor a
   * devolve: o Radar a grava na hora, sem depender do webhook trazê-la de
   * volta (a Evolution avisa envio pela API com outro evento, SEND_MESSAGE).
   */
  sendText(
    phoneE164: string,
    text: string,
  ): Promise<ResultadoEnvio>;

  connectionStatus(): Promise<WaConnection>;

  /**
   * Pergunta ao WhatsApp quais destes telefones (E.164 sem "+") têm conta.
   *
   * Devolve só os números que o provedor respondeu, com a chave igual à que
   * foi pedida. Número ausente do resultado = não se sabe; quem chama não
   * deve gravar "não tem" por falta de resposta.
   *
   * Poucos por vez, e cada número uma vez só: consultar muito número
   * desconhecido é padrão de spam para o WhatsApp.
   */
  checkNumbers?(phonesE164: string[]): Promise<Record<string, boolean>>;

  /**
   * Mapa LID → telefone E.164 montado a partir da agenda do provedor.
   *
   * O WhatsApp guarda a mesma pessoa duas vezes: a entrada do caderno de
   * endereços, com telefone, e a do chat, endereçada por LID. O nome liga as
   * duas. É inferência, não verdade — por isso só casa nome com homônimo
   * ÚNICO do outro lado, e o `remoteJidAlt` de uma mensagem, quando existe,
   * tem precedência sobre isto.
   */
  fetchLidMap?(): Promise<LidMapResult>;

  /**
   * Todos os nomes que o provedor conhece para cada LID (só dígitos): o nome
   * salvo na agenda do celular, o pushName, o nome verificado de empresa.
   * É a matéria-prima das sugestões de vínculo.
   */
  nomesPorLid?(): Promise<Record<string, string[]>>;

  /**
   * Amostra de diagnóstico: as CHAVES cruas de algumas mensagens, como o
   * provedor as devolve.
   *
   * Opcional — só a Evolution implementa. Existe porque 99,6% do histórico
   * chega endereçado apenas por LID, e decidir o que fazer com isso depende de
   * saber o que mais vem no `key`. Deduzir pela documentação já custou caro
   * neste projeto.
   *
   * Devolve só a chave e o tipo, NUNCA o conteúdo da mensagem: o que
   * interessa aqui são os campos de endereçamento, e conversa de paciente não
   * tem por que passar por uma rota de diagnóstico.
   */
  debugKeySample?(limit: number): Promise<unknown[]>;

  /**
   * Como o webhook está cadastrado no provedor. `null` = nenhum cadastrado.
   *
   * Opcional — só a Evolution implementa. Existe porque um webhook quebrado
   * não dá erro em lugar nenhum: a conexão aparece "open", o histórico
   * sincroniza, e só as mensagens novas deixam de chegar.
   *
   * Nunca devolve o segredo, só se ele confere.
   */
  webhookConfig?(): Promise<WebhookConfig | null>;
}

export type ResultadoEnvio = {
  providerMessageId: string;
  /** Status que o provedor devolveu no envio (na Evolution, quase sempre "PENDING"). */
  status: StatusEnvio | null;
  /** O status como o provedor escreveu, para o registro ("PENDING", "SERVER_ACK"…). */
  statusBruto: string | null;
  mensagem: NormalizedMessage | null;
};

/**
 * Erro do provedor ao enviar, com o que importa para decidir se dá para
 * tentar de novo: `definitivo` = o provedor recusou e nada saiu (número sem
 * WhatsApp, chave errada); sem isso, não se sabe se a mensagem saiu.
 */
export class ErroDeEnvio extends Error {
  constructor(
    message: string,
    readonly definitivo: boolean,
  ) {
    super(message);
    this.name = "ErroDeEnvio";
  }
}

export type WebhookConfig = {
  habilitado: boolean;
  /** A URL sem a query string, que pode carregar o segredo. */
  url: string | null;
  eventos: string[];
  /**
   * "Webhook by events" ligado: a Evolution acrescenta o nome do evento ao
   * caminho (…/webhook/messages-upsert), que não é a nossa rota.
   */
  porEvento: boolean;
  /** O segredo cadastrado confere com WHATSAPP_WEBHOOK_SECRET? */
  segredoOk: boolean;
};

// ============================================================================
//  Utilidades compartilhadas entre adaptadores
// ============================================================================

/**
 * "5535988887777@s.whatsapp.net" -> "5535988887777"
 *
 * Extração pura, SEM validação: devolve os dígitos de qualquer JID. Um LID
 * ("24515790798917@lid") sai daqui como se fosse telefone, porque a função não
 * tem como saber. Quem vai usar o resultado como identidade de lead precisa
 * checar `isLidJid()` antes e validar o número depois — ver `ingestMessages`.
 */
export function jidToPhone(jid: string): string {
  return String(jid ?? "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

export function isGroupJid(jid: string): boolean {
  return String(jid ?? "").includes("@g.us");
}

/**
 * JID endereçado por LID (Linked ID), o identificador interno que o WhatsApp
 * passou a usar no lugar do número por privacidade.
 *
 * O número dentro de um "@lid" NÃO é telefone: é opaco, tem 14–15 dígitos e
 * não bate com nada da agenda. Tratá-lo como telefone cria um lead fantasma
 * por conversa e quebra a deduplicação — foi o que aconteceu na primeira
 * sincronização real.
 */
export function isLidJid(jid: string): boolean {
  return String(jid ?? "").includes("@lid");
}

/** Aceita epoch em segundos ou milissegundos, ou uma data ISO. */
export function toIsoDate(value: unknown): string {
  if (typeof value === "number") {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string") {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && asNumber > 0) return toIsoDate(asNumber);
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

