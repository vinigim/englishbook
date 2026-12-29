-- ============================================================================
--  Lux Derma — nome do equipamento: Laser CO2 Punto da marca Deka (#203)
--  ----------------------------------------------------------------------------
--  O cadastro em `equipment` dizia "Laser CO2 SmartXide Punto - Deka" (0034).
--  O nome a exibir é "Laser CO2 Punto da marca Deka", o mesmo da mensagem de
--  apresentação. O nome do cadastro vai para o catálogo que a IA recebe, a
--  mensagem de "Janelas da rota" e a agenda.
--  Só o nome muda; o id fica, então locações e ofertas continuam ligadas.
--  Rode no SQL Editor do Supabase. Seguro rodar mais de uma vez.
-- ============================================================================

update public.equipment
   set name = 'Laser CO2 Punto da marca Deka'
 where name ilike '%smartxide%punto%';
