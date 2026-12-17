/**
 * `fetch` para o Supabase que aguenta o relógio do servidor atrasado.
 *
 * Logo depois de renovar a sessão, o token novo pode chegar ao banco com a
 * hora de emissão um ou dois segundos "no futuro" para o relógio dele. O
 * PostgREST recusa com 401 e o código PGRST303 ("JWT issued at future"). O
 * supabase-js devolve isso como `error` e `data: null`, e quem lia só `data`
 * caía em lista vazia: foi assim que a Agenda mostrou 0 aluguéis e nada a
 * receber em 16/12, com as locações todas no banco.
 *
 * Aqui a mesma requisição é repetida depois de uma pausa curta, só para esse
 * código. Qualquer outra resposta passa direto.
 */

const PAUSAS_MS = [1500, 2500];

async function eTokenNoFuturo(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  if (/PGRST303/.test(res.headers.get("proxy-status") ?? "")) return true;
  try {
    const corpo = (await res.clone().json()) as { code?: string } | null;
    return corpo?.code === "PGRST303";
  } catch {
    return false;
  }
}

export const fetchQueAguentaRelogio: typeof fetch = async (input, init) => {
  let res = await fetch(input, init);
  // Corpo em stream não dá para mandar de novo; o supabase-js manda texto.
  const podeRepetir = init?.body == null || typeof init.body === "string";
  for (const pausa of PAUSAS_MS) {
    if (!podeRepetir || !(await eTokenNoFuturo(res))) break;
    await new Promise((r) => setTimeout(r, pausa));
    res = await fetch(input, init);
  }
  return res;
};
