import { BLOCOS_CO2 } from "./tabela-precos";
import { tratamentoDoMedico } from "./apresentacao";

/**
 * Primeiro contato pelo WhatsApp, montado por regra (sem IA), com uma frase
 * de uso do laser para a especialidade do lead.
 *
 * Regras do dono para o pitch, todas aqui:
 *  - "Laser CO2 Punto da marca Deka";
 *  - a partir de R$ 1.300 (até 2 horas), com os blocos da TABELA_CO2 escritos
 *    como "até X horas", em lista espaçada;
 *  - entrega, instalação e suporte; frete grátis na primeira locação.
 *
 * A especialidade vem SÓ do campo "Especialidade" da ficha. Sem ela, ou com
 * uma especialidade que não dá para ler com segurança ("validar", "ou",
 * duas áreas diferentes), vai a frase genérica, sem citar procedimento.
 */

export type AreaDoPitch = "oftalmo" | "derma" | "plastica" | "hof" | "generica";

const FRASE: Record<AreaDoPitch, string> = {
  oftalmo:
    "Na oftalmologia, ele é usado em cirurgias de blefaroplastia e no rejuvenescimento da região dos olhos.",
  derma:
    "Na dermatologia, é muito usado em rejuvenescimento (resurfacing), cicatrizes e lesões de pele.",
  plastica:
    "Na cirurgia plástica, é usado em rejuvenescimento e no tratamento de cicatrizes, inclusive as cirúrgicas.",
  hof: "Na odontologia e na harmonização orofacial, ele pode complementar os procedimentos da sua área.",
  generica: "É indicado para rejuvenescimento da pele e tratamento de cicatrizes.",
};

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** A área da frase, lida do campo Especialidade. Na dúvida, genérica. */
export function areaDaEspecialidade(especialidade: string | null | undefined): AreaDoPitch {
  const e = semAcento(String(especialidade ?? "")).trim();
  if (!e) return "generica";
  // Dúvida escrita no próprio campo: não dá para confiar.
  if (/validar|\?|\bou\b|fornecedor|concorrente/.test(e)) return "generica";

  const areas = new Set<AreaDoPitch>();
  // Plástica ocular/palpebral é oftalmologia, não cirurgia plástica.
  if (/oftalm|oculoplast|plastica (ocular|palpebral)|blefaro/.test(e)) areas.add("oftalmo");
  if (/dermat/.test(e)) areas.add("derma");
  if (/cirurgi.{0,4}plastic|plastica facial|^plastica$|cirurgia plastica|cirurgiao plastico/.test(e) &&
      !/plastica (ocular|palpebral)/.test(e)) {
    areas.add("plastica");
  }
  if (/dentist|odonto|\bhof\b/.test(e)) areas.add("hof");
  if (/harmoniza/.test(e) && !areas.has("derma")) areas.add("hof");

  if (areas.size === 1) return [...areas][0];
  return "generica";
}

export function fraseDeUso(especialidade: string | null | undefined): string {
  return FRASE[areaDaEspecialidade(especialidade)];
}

function reais(valor: number): string {
  return `R$ ${valor.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
}

export function primeiroContatoWhatsApp(lead: {
  sheet_name?: string | null;
  display_name?: string | null;
  specialty?: string | null;
}): string {
  const tratamento = tratamentoDoMedico(lead.sheet_name, lead.display_name);
  const menor = BLOCOS_CO2[0];
  const blocos = BLOCOS_CO2.map(
    (b) => `⏳ Até ${b.horas} horas: ${reais(b.valor)}`,
  ).join("\n\n");

  return [
    `${tratamento ? `Olá, ${tratamento}!` : "Olá!"} Tudo bem? Sou o Vinicius, da Lux Derma, de Penápolis/SP. Trabalhamos com locação do Laser CO2 Punto da marca Deka, laser de CO2 fracionado para clínicas.`,
    fraseDeUso(lead.specialty),
    `Valores a partir de ${reais(menor.valor)} (até ${menor.horas} horas):`,
    blocos,
    "Inclui entrega, instalação e suporte durante a locação. Frete grátis na primeira locação.",
    "Faz sentido para você? Se quiser, me diga quantas horas precisa que eu vejo uma data sem compromisso.",
  ].join("\n\n");
}
