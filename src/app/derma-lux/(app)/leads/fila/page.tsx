import {
  contarLimitesHoje,
  getFilaDoDia,
  getLeadsInboxPorIds,
  resolverAusentesDaFila,
} from "../../../leads-data";
import { SECOES } from "../../../fila-do-dia";
import { FilaDoDia } from "../FilaDoDia";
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
  const [fila, limites] = await Promise.all([getFilaDoDia(), contarLimitesHoje()]);
  const ids = fila
    ? Array.from(new Set(SECOES.flatMap((s) => (fila.secoes[s] ?? []).map((i) => i.leadId))))
    : [];
  const rows = await getLeadsInboxPorIds(ids);
  const filaResolvida = await resolverAusentesDaFila(
    fila,
    new Set(rows.map((r) => r.lead.id)),
  );

  return (
    <div>
      <h1 className="font-display text-3xl text-ink tracking-tight mb-6">Fila do dia</h1>
      <FilaDoDia fila={filaResolvida} rows={paraALista(rows)} limites={limites} leve />
    </div>
  );
}
