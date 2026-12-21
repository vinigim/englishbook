-- ============================================================================
--  Lux Derma — Envio de WhatsApp pelo servidor (Evolution), com trava
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  Até aqui o Radar só PREPARAVA a mensagem: quem enviava era o WhatsApp Web
--  aberto no navegador. Essa sessão caía toda hora (cada janela nova virava
--  um aparelho novo, a janela expirava e o celular mostrava "Logged out"),
--  houve bloqueio por excesso de tentativas de vínculo e mensagens ficaram
--  presas como pendentes sem confirmação de entrega. A Evolution, que já
--  recebe as mensagens do Radar, continuava ativa.
--
--  Agora o servidor envia pela Evolution. Para isso não virar disparo
--  duplicado nem estourar o chip, cada envio passa por esta tabela:
--
--    wa_envios       um registro por envio, com chave única (lead + número +
--                    texto + dia). A segunda tentativa igual bate na chave e
--                    devolve o registro original em vez de mandar de novo.
--    wa_envios_log   auditoria: cada envio, cada tentativa bloqueada (e por
--                    quê), cada erro e cada liberação manual.
--    wa_envio_config uma linha só: envio a leads liberado ou não, e os
--                    números de teste. Começa BLOQUEADO: até o dono liberar,
--                    só os números de teste recebem.
--
--  E o status "lida" (tiques azuis) passa a existir ao lado de "entregue".
--
--  O QUE MUDA
--
--  Três tabelas novas e um gatilho em wa_messages que copia o status da
--  mensagem para o envio correspondente. Em wa_messages, a regra de status
--  ganha "lida", e as mensagens nossas já marcadas como entregues cujo
--  registro mostra leitura (READ/PLAYED) passam a "lida". Nenhuma linha é
--  apagada.
-- ============================================================================

-- ---------------------------------------------------------- status "lida"

alter table public.wa_messages
  drop constraint if exists wa_messages_status_check;

alter table public.wa_messages
  add constraint wa_messages_status_check
  check (status is null or status in ('pendente', 'enviada', 'entregue', 'lida', 'falhou'));

comment on column public.wa_messages.status is
  'Só mensagens nossas: pendente, enviada (1 tique), entregue (2 tiques), lida (tiques azuis) ou falhou. Nulo em mensagem recebida ou sem informação.';

update public.wa_messages m
   set status = 'lida'
 where m.direction = 'out'
   and m.status = 'entregue'
   and (
     m.raw ->> 'status' in ('READ', 'PLAYED')
     or exists (
       select 1
         from jsonb_array_elements(
                case when jsonb_typeof(m.raw -> 'MessageUpdate') = 'array'
                     then m.raw -> 'MessageUpdate' else '[]'::jsonb end
              ) u
        where u ->> 'status' in ('READ', 'PLAYED')
     )
   );

-- ---------------------------------------------------------------- envios

create table if not exists public.wa_envios (
  id                   uuid primary key default gen_random_uuid(),
  -- sha256 de lead + número + texto normalizado + dia de São Paulo.
  chave                text not null unique,
  lead_id              uuid references public.wa_leads(id) on delete set null,
  telefone             text not null,
  texto                text not null,
  texto_hash           text not null,
  tipo                 text not null
                       check (tipo in ('primeiro_contato', 'conversa', 'teste')),
  origem               text not null
                       check (origem in ('manual', 'muse', 'rotina')),
  disparado_por        uuid,
  canal                text not null default 'whatsapp_evolution',
  status               text not null default 'enviando'
                       check (status in ('enviando', 'pendente', 'enviada', 'entregue', 'lida', 'falhou')),
  status_evolution     text,
  provider_message_id  text,
  erro                 text,
  criado_em            timestamptz not null default now(),
  enviado_em           timestamptz,
  status_em            timestamptz,
  liberado_em          timestamptz,
  liberado_por         uuid,
  liberado_motivo      text
);

create index if not exists wa_envios_lead_idx on public.wa_envios (lead_id, criado_em desc);
create index if not exists wa_envios_telefone_idx on public.wa_envios (telefone, texto_hash, criado_em desc);
create index if not exists wa_envios_msg_idx on public.wa_envios (provider_message_id);
create index if not exists wa_envios_criado_idx on public.wa_envios (criado_em desc);

comment on table public.wa_envios is
  'Envios de WhatsApp feitos pelo servidor (Evolution). Chave única impede o mesmo envio duas vezes.';
comment on column public.wa_envios.status is
  'enviando (pedido em curso), pendente (sem confirmação), enviada (1 tique), entregue (2 tiques), lida, falhou (a Evolution recusou; nada saiu).';
comment on column public.wa_envios.liberado_em is
  'Alguém conferiu a conversa e liberou reenviar o mesmo texto apesar deste envio sem confirmação.';

create table if not exists public.wa_envios_log (
  id         bigint generated always as identity primary key,
  envio_id   uuid references public.wa_envios(id) on delete set null,
  lead_id    uuid references public.wa_leads(id) on delete set null,
  evento     text not null check (evento in (
               'enviado', 'erro', 'bloqueado_duplicado', 'bloqueado_pendente',
               'bloqueado_limite', 'bloqueado_liberacao', 'bloqueado_lead',
               'liberado', 'config'
             )),
  motivo     text,
  origem     text,
  user_id    uuid,
  criado_em  timestamptz not null default now()
);

create index if not exists wa_envios_log_criado_idx on public.wa_envios_log (criado_em desc);
create index if not exists wa_envios_log_lead_idx on public.wa_envios_log (lead_id, criado_em desc);

comment on table public.wa_envios_log is
  'Auditoria dos envios pelo servidor: enviados, bloqueados (com motivo), erros e liberações. Sem texto de mensagem nem chave da Evolution.';

create table if not exists public.wa_envio_config (
  id              boolean primary key default true check (id),
  liberado        boolean not null default false,
  numeros_teste   text[] not null default '{}',
  atualizado_em   timestamptz not null default now(),
  atualizado_por  uuid
);

insert into public.wa_envio_config (id) values (true) on conflict (id) do nothing;

comment on table public.wa_envio_config is
  'Uma linha. liberado = false: o servidor só envia para numeros_teste (só dígitos, com 55).';

-- Leitura para a equipe; escrita só pelo servidor (service role, que ignora
-- RLS), porque é lá que ficam a trava e o registro.
alter table public.wa_envios       enable row level security;
alter table public.wa_envios_log   enable row level security;
alter table public.wa_envio_config enable row level security;

drop policy if exists "wa_envios_staff_read" on public.wa_envios;
create policy "wa_envios_staff_read"
  on public.wa_envios for select to authenticated
  using (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()));

drop policy if exists "wa_envios_log_staff_read" on public.wa_envios_log;
create policy "wa_envios_log_staff_read"
  on public.wa_envios_log for select to authenticated
  using (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()));

drop policy if exists "wa_envio_config_staff_read" on public.wa_envio_config;
create policy "wa_envio_config_staff_read"
  on public.wa_envio_config for select to authenticated
  using (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()));

-- ------------------------------------------- status da mensagem → envio
-- O tique pode chegar por qualquer caminho (webhook, conferência, backfill):
-- todos gravam em wa_messages. O gatilho leva o status ao envio, para a tela
-- do envio nunca dizer menos (ou mais) do que a conversa.

create or replace function public.wa_envio_ordem(s text)
returns int language sql immutable as $$
  select case s
    when 'enviando' then 0
    when 'falhou'   then 0
    when 'pendente' then 1
    when 'enviada'  then 2
    when 'entregue' then 3
    when 'lida'     then 4
    else -1
  end
$$;

create or replace function public.wa_envios_status_da_mensagem()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction = 'out' and new.status is not null and new.provider_message_id is not null then
    update public.wa_envios e
       set status = new.status,
           status_em = now(),
           lead_id = coalesce(e.lead_id, new.lead_id)
     where e.provider_message_id = new.provider_message_id
       and e.status is distinct from new.status
       -- Só anda para a frente. "Falhou" na mensagem não desfaz um tique já
       -- confirmado; já um envio marcado "falhou" que aparece na conversa
       -- saiu de fato, e anda.
       and (
         (new.status = 'falhou' and e.status in ('enviando', 'pendente'))
         or (new.status <> 'falhou'
             and public.wa_envio_ordem(new.status) > public.wa_envio_ordem(e.status))
       );
  end if;
  return new;
end;
$$;

drop trigger if exists wa_messages_status_para_envio on public.wa_messages;
create trigger wa_messages_status_para_envio
  after insert or update of status on public.wa_messages
  for each row execute function public.wa_envios_status_da_mensagem();
