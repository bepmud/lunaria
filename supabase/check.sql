-- Only for a disposable database immediately after the initial migration.
begin;
set local search_path=lunaria,pg_catalog;
do $$
declare h bigint:=floor(extract(epoch from now())/3600)::bigint;
begin
  if (select count(*) from catalog where rank=0 and owner is null)<>14 or
    (select name from catalog where id=0) is distinct from 'Иней' then raise exception 'seed'; end if;
  if has_schema_privilege('anon','lunaria','USAGE') or has_schema_privilege('authenticated','lunaria','USAGE') or
    exists(select from pg_tables where schemaname='lunaria' and not rowsecurity) then raise exception 'permissions'; end if;
  insert into players(id,data) select i::text,jsonb_build_object('period',h,'rolls',array[0,1]) from generate_series(1,100) i;
  insert into accounts select id,id,id,'test',decode('01','hex') from players;
  if claim_slot('1',0,h-1) or claim_slot('1',-1,h) or claim_slot('1',9,h) then raise exception 'stale'; end if;
  update catalog set paused=true where id=0;
  if claim_slot('1',0,h) then raise exception 'paused'; end if;
  update catalog set paused=false where id=0;
  if not claim_slot('1',0,h) then raise exception 'claim'; end if;
  if claim_slot('1',1,h) or claim_slot('2',0,h) then raise exception 'duplicate'; end if;
  if not claim_slot('2',1,h) then raise exception 'lost claim'; end if;
  insert into likes select 0,id from accounts;
  insert into likes values(0,'1') on conflict do nothing;
  if (select rank from catalog where id=0)<>5 then raise exception 'rank'; end if;
  update catalog set manual_rank=0 where id=0;
  delete from likes where player='1';
  if (select rank from catalog where id=0)<>0 then raise exception 'override'; end if;
  update catalog set manual_rank=null where id=0;
  if not exists(select from catalog where id=0 and rank=4 and likes=99) then raise exception 'unlike'; end if;
end $$;
rollback;