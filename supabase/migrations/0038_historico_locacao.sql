-- ============================================================================
--  Lux Derma — Histórico de alterações da locação
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  Uma locação editada perdia o valor anterior: a linha de `rentals` era
--  sobrescrita e não ficava registro de quem mudou, quando, nem o que havia
--  antes. Em 18/12, a locação da Dra. Camila em 21/12 (R$ 1.800, 07:30–10:30)
--  não tinha como mostrar se valor ou horário tinham sido alterados.
--
--  Um gatilho no banco grava cada criação, alteração e exclusão de locação,
--  venha do app ou de qualquer outro caminho (SQL, painel do Supabase). Na
--  alteração, só os campos que mudaram, com o valor de antes e o de depois.
--
--  O QUE MUDA
--
--  Uma tabela nova e um gatilho em `rentals`. Nenhum dado existente é
--  alterado. As alterações feitas antes desta migração não têm histórico.
-- ============================================================================

create table if not exists public.rentals_historico (
  id                  bigint generated always as identity primary key,
  -- Sem chave estrangeira: o histórico sobrevive à exclusão da locação.
  rental_id           uuid not null,
  acao                text not null check (acao in ('criada', 'alterada', 'excluida')),
  alterado_em         timestamptz not null default now(),
  alterado_por        uuid,
  alterado_por_email  text,
  campos              text[] not null default '{}',
  antes               jsonb,
  depois              jsonb
);

create index if not exists rentals_historico_rental_idx
  on public.rentals_historico (rental_id, alterado_em desc);

comment on table public.rentals_historico is
  'Criação, alteração e exclusão de locações, gravadas pelo gatilho rentals_historico_trg. Na alteração, antes/depois trazem só os campos que mudaram.';

create or replace function public.rentals_registrar_historico()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes   jsonb;
  v_depois  jsonb;
  v_campos  text[] := '{}';
  v_chave   text;
  v_uid     uuid := auth.uid();
  v_email   text := nullif(auth.jwt() ->> 'email', '');
  -- Colunas que não são do negócio: não entram no histórico.
  v_ignorar text[] := array['created_at', 'freigth_price'];
begin
  if v_email is null and v_uid is not null then
    select email into v_email from auth.users where id = v_uid;
  end if;

  if tg_op = 'INSERT' then
    insert into public.rentals_historico
      (rental_id, acao, alterado_por, alterado_por_email, depois)
    values
      (new.id, 'criada', v_uid, v_email, to_jsonb(new) - v_ignorar);
    return new;
  elsif tg_op = 'DELETE' then
    insert into public.rentals_historico
      (rental_id, acao, alterado_por, alterado_por_email, antes)
    values
      (old.id, 'excluida', v_uid, v_email, to_jsonb(old) - v_ignorar);
    return old;
  end if;

  v_antes := '{}';
  v_depois := '{}';
  for v_chave in select jsonb_object_keys(to_jsonb(new) - v_ignorar) loop
    if (to_jsonb(old) -> v_chave) is distinct from (to_jsonb(new) -> v_chave) then
      v_campos := v_campos || v_chave;
      v_antes := v_antes || jsonb_build_object(v_chave, to_jsonb(old) -> v_chave);
      v_depois := v_depois || jsonb_build_object(v_chave, to_jsonb(new) -> v_chave);
    end if;
  end loop;

  -- Salvar sem mudar nada não vira histórico.
  if array_length(v_campos, 1) is not null then
    insert into public.rentals_historico
      (rental_id, acao, alterado_por, alterado_por_email, campos, antes, depois)
    values
      (new.id, 'alterada', v_uid, v_email, v_campos, v_antes, v_depois);
  end if;
  return new;
end;
$$;

drop trigger if exists rentals_historico_trg on public.rentals;
create trigger rentals_historico_trg
  after insert or update or delete on public.rentals
  for each row execute function public.rentals_registrar_historico();

alter table public.rentals_historico enable row level security;

-- Mesma regra de leitura de `rentals`. Ninguém escreve direto: só o gatilho.
drop policy if exists "rentals_historico_leitura" on public.rentals_historico;
create policy "rentals_historico_leitura"
  on public.rentals_historico
  for select
  to authenticated
  using (true);
