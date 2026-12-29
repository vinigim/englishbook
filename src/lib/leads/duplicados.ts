/**
 * Possíveis duplicados no radar: a mesma clínica ou pessoa em mais de um card.
 *
 * Três sinais, do mais forte ao mais fraco:
 *   - o mesmo @ do Instagram;
 *   - os mesmos 8 últimos dígitos do telefone (o 9º dígito e o 55 variam);
 *   - o mesmo nome, sem acento e sem caixa.
 *
 * Cards ligados por qualquer sinal ficam no mesmo grupo. Isto só aponta:
 * o mesmo @ pode ser a clínica de vários médicos, e juntar continua sendo
 * decisão do dono, na ficha ("Juntar com outro lead").
 */

export type LeadDup = {
  id: string;
  nome: string;
  instagram: string | null;
  telefone: string | null;
};

export type MotivoDup = "instagram" | "telefone" | "nome";

export type GrupoDup = {
  leads: LeadDup[];
  motivos: MotivoDup[];
};

export function chaveNome(nome: string): string | null {
  const k = nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  // Nome curto demais ("ana", "dra") junta gente que não tem nada a ver.
  return k.length >= 8 && k.includes(" ") ? k : null;
}

/**
 * Tira o título do começo do nome: "Dra Ana Souza" e "Ana Souza" são a mesma
 * pessoa (#203: o par da fila de 29/12 só diferia no "Dra").
 */
export function semTituloNoNome(nome: string): string {
  return nome.replace(/^\s*(dr|dra|doutor|doutora)\.?\s+/i, "");
}

export function chaveTelefone(telefone: string | null): string | null {
  const d = (telefone ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-8) : null;
}

export function chaveInstagram(handle: string | null): string | null {
  const h = (handle ?? "").trim().replace(/^@/, "").toLowerCase();
  return h.length >= 3 ? h : null;
}

/**
 * Nome + cidade: o sinal da importação. Nome sozinho junta homônimos de
 * cidades diferentes; com a cidade, só a mesma pessoa ou clínica.
 */
export function chaveNomeCidade(nome: string | null, cidade: string | null): string | null {
  // "Dra. Ana Souza" e "Ana Souza" são a mesma pessoa.
  const semTitulo = semTituloNoNome(nome ?? "");
  const n = semTitulo ? chaveNome(semTitulo) : null;
  const c = (cidade ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*[-/(].*$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return n && c ? `${n}|${c}` : null;
}

export function acharDuplicados(leads: LeadDup[]): GrupoDup[] {
  const pai = new Map<string, string>(leads.map((l) => [l.id, l.id]));
  const raiz = (id: string): string => {
    let r = id;
    while (pai.get(r) !== r) r = pai.get(r)!;
    pai.set(id, r);
    return r;
  };
  // Motivos por par de raízes unidas: guardados por lead e somados no fim.
  const motivosDe = new Map<string, Set<MotivoDup>>();

  const sinais: [MotivoDup, (l: LeadDup) => string | null][] = [
    ["instagram", (l) => chaveInstagram(l.instagram)],
    ["telefone", (l) => chaveTelefone(l.telefone)],
    ["nome", (l) => chaveNome(semTituloNoNome(l.nome))],
  ];

  for (const [motivo, chave] of sinais) {
    const primeiro = new Map<string, string>();
    for (const l of leads) {
      const k = chave(l);
      if (!k) continue;
      const outro = primeiro.get(k);
      if (!outro) {
        primeiro.set(k, l.id);
        continue;
      }
      for (const id of [outro, l.id]) {
        if (!motivosDe.has(id)) motivosDe.set(id, new Set());
        motivosDe.get(id)!.add(motivo);
      }
      const a = raiz(outro);
      const b = raiz(l.id);
      if (a !== b) pai.set(b, a);
    }
  }

  const grupos = new Map<string, LeadDup[]>();
  for (const l of leads) {
    const r = raiz(l.id);
    if (!grupos.has(r)) grupos.set(r, []);
    grupos.get(r)!.push(l);
  }

  const ordem: MotivoDup[] = ["instagram", "telefone", "nome"];
  return [...grupos.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const m = new Set<MotivoDup>();
      for (const l of g) for (const x of motivosDe.get(l.id) ?? []) m.add(x);
      return { leads: g, motivos: ordem.filter((x) => m.has(x)) };
    })
    .sort(
      (a, b) =>
        ordem.indexOf(a.motivos[0]) - ordem.indexOf(b.motivos[0]) ||
        a.leads[0].nome.localeCompare(b.leads[0].nome, "pt-BR"),
    );
}
