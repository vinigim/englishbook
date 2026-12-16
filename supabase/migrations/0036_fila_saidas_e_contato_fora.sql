-- ============================================================================
--  Lux Derma — Saída da Fila do dia com motivo, contato por fora e follows
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  1. O "feito" da Fila do dia era recalculado a cada visita. Quando o lead
--     mudava de estado (temperatura desfeita, marca do Instagram desmarcada),
--     o item voltava a pendente e o contador andava para trás (17/46 virou
--     16/46). Agora, quando um item sai da fila, a saída fica gravada aqui com
--     o motivo, e não volta mais naquele dia.
--
--  2. Lead chamado fora do WhatsApp ligado ao Radar (outro celular, ligação)
--     continuava "nunca abordado" e voltava à fila no dia seguinte. Foi o caso
--     de um lead em 14/12: nenhuma mensagem para o número dele passou pelo
--     WhatsApp do Radar. `contato_fora_em` registra esse contato e conta como
--     mensagem nossa para a fila e para a cadência.
--
--  3. Follows do Instagram não passavam pelo painel, e o limite diário era
--     controlado na mão. `instagram_seguido_em` é a marca "Segui no Instagram".
--
--  O QUE MUDA
--
--  Uma tabela nova e duas colunas novas em wa_leads, nulas por padrão. Nenhum
--  dado existente é alterado.
-- ============================================================================

alter table public.wa_leads
  add column if not exists contato_fora_em timestamptz;

alter table public.wa_leads
  add column if not exists instagram_seguido_em timestamptz;

comment on column public.wa_leads.contato_fora_em is
  'Quando o dono marcou que chamou o lead fora do WhatsApp do Radar (outro celular, ligação). Conta como mensagem nossa.';
comment on column public.wa_leads.instagram_seguido_em is
  'Quando o dono marcou que seguiu o perfil do lead no Instagram. Conta no limite diário de follows.';

create table if not exists public.fila_do_dia_saidas (
  dia        date not null,
  lead_id    uuid not null references public.wa_leads(id) on delete cascade,
  secao      text not null,
  motivo     text not null
             check (motivo in (
               'mensagem_enviada', 'respondido', 'ja_chamei', 'robo',
               'duplicado', 'numero_errado', 'sem_canal', 'fora_do_jogo'
             )),
  criado_em  timestamptz not null default now(),
  primary key (dia, lead_id)
);

create index if not exists fila_do_dia_saidas_lead_idx
  on public.fila_do_dia_saidas (lead_id);

comment on table public.fila_do_dia_saidas is
  'Itens que saíram da Fila do dia, com o motivo. Ver src/app/derma-lux/fila-do-dia.ts.';

alter table public.fila_do_dia_saidas enable row level security;

drop policy if exists "fila_do_dia_saidas_staff" on public.fila_do_dia_saidas;
create policy "fila_do_dia_saidas_staff"
  on public.fila_do_dia_saidas
  for all
  to authenticated
  using (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()))
  with check (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()));
