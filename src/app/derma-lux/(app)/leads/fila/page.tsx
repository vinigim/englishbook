import { Suspense } from "react";
import {
  contarLimitesHoje,
  getFilaDoDia,
  getLeadsInboxPorIds,
  idsQueEscreveramDesde,
  resolverAusentesDaFila,
} from "../../../leads-data";
import { SECOES } from "../../../fila-do-dia";
import { FilaDoDia, LimitesDoDia } from "../FilaDoDia";
import { paraALista } from "../para-a-lista";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Fila do dia — Lux Derma",
};

/**
 * A Fila do dia sozinha (#187, item 2).
 *
 * No Radar, cada toque na fila (tirar da fila, enviar) recarrega a página
 * inteira, e com ela a base toda de leads (1.220 registros, ~375 KB) vai de
 * novo para o celular. Aqui só os leads que estão na fila de hoje são lidos
 * e enviados ao navegador, então cada toque recarrega só eles.
 */
export default async function FilaPage() {
  // Os limites do dia (directs, follows, WhatsApp novos) fazem uma contagem por
  // lead chamado hoje. Eles chegam em seguida, num bloco à parte, para a fila
  // não esperar por eles (#192: a primeira carga passava de 20 s).
  const fila = await getFilaDoDia();
  const ids = fila
    ? Array.from(new Set(SECOES.flatMap((s) => (fila.secoes[s] ?? []).map((i) => i.leadId))))
    : [];
  // Quem escreveu depois da montagem, mesmo fora da fila: o bloco do topo
  // mostra quem espera resposta (#200, ideia 1).
  const escreveram = fila ? await idsQueEscreveramDesde(fila.gerada_em) : [];
  const rows = await getLeadsInboxPorIds(Array.from(new Set([...ids, ...escreveram])));
  const filaResolvida = await resolverAusentesDaFila(
    fila,
    new Set(rows.map((r) => r.lead.id)),
  );

  return (
    <div>
      <h1 className="font-display text-3xl text-ink tracking-tight mb-6">Fila do dia</h1>
      <Suspense
        fallback={<p className="text-sm text-muted mb-3">Contando os limites do dia…</p>}
      >
        <LimitesAoVivo />
      </Suspense>
      <FilaDoDia fila={filaResolvida} rows={paraALista(rows)} leve />
    </div>
  );
}

async function LimitesAoVivo() {
  const limites = await contarLimitesHoje();
  return (
    <div className="mb-3 border border-line bg-paper px-4 pb-3">
      <LimitesDoDia limites={limites} />
    </div>
  );
}
