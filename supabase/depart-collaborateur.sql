-- ============================================================================
-- ReproBench — Départ d'un collaborateur (RGPD)
--
-- 1. Compte INACTIF = plus aucune connexion (le serveur suspend le login,
--    api/set-active.js) ; en plus, la base refuse toute écriture d'un compte
--    inactif, même avec une session encore ouverte. Réversible.
-- 2. ANONYMISATION (api/anonymize-collaborator.js) : le nom devient
--    « Ex-collaborateur 01, 02… », les commentaires libres sont effacés
--    (ils peuvent contenir des noms), ainsi que les heures de connexion, le
--    chrono et la trace des commentaires dans le journal. Les heures, les
--    quantités et les machines restent : les statistiques de l'atelier
--    restent justes. Irréversible.
--
-- Idempotent. À lancer après les autres fichiers supabase/*.sql.
-- ============================================================================

alter table collaborateurs add column if not exists anonymized_at timestamptz;

-- ---------------------------------------------------------------------------
-- 1. Un compte inactif ne peut plus rien écrire
-- ---------------------------------------------------------------------------
create or replace function block_inactive_writes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('reprobench.purge', true), '') <> 'on'   -- anonymisation / suppression par le serveur
     and auth.uid() is not null and not is_responsable()
     and exists (select 1 from collaborateurs c where c.user_id = auth.uid() and not c.active) then
    raise exception 'Compte désactivé : adressez-vous au responsable.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists declarations_block_inactive on declarations;
create trigger declarations_block_inactive before insert or update on declarations
  for each row execute function block_inactive_writes();
drop trigger if exists operations_block_inactive on operations;
create trigger operations_block_inactive before insert or update on operations
  for each row execute function block_inactive_writes();

-- ---------------------------------------------------------------------------
-- 2. Anonymisation (appelée uniquement par le serveur, clé service_role)
-- ---------------------------------------------------------------------------
create or replace function anonymize_collaborateur(p_user uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v_n int; v_label text;
begin
  if not exists (select 1 from collaborateurs where user_id = p_user) then
    raise exception 'Collaborateur introuvable.';
  end if;
  if exists (select 1 from collaborateurs where user_id = p_user and anonymized_at is not null) then
    return (select display_name from collaborateurs where user_id = p_user);
  end if;

  -- Numéro suivant : Ex-collaborateur 01, 02, 03…
  select coalesce(max(nullif(regexp_replace(display_name, '\D', '', 'g'), '')::int), 0) + 1 into v_n
    from collaborateurs where anonymized_at is not null;
  v_label := 'Ex-collaborateur ' || lpad(v_n::text, 2, '0');

  -- Effacer des commentaires ne doit pas recréer une trace dans le journal,
  -- ni être bloqué par une semaine validée : on suspend ces deux contrôles
  -- le temps de cette transaction (comme pour la suppression complète).
  perform set_config('reprobench.purge', 'on', true);
  alter table declarations disable trigger declarations_journal;
  if exists (select 1 from pg_trigger where tgname = 'operations_journal') then
    alter table operations disable trigger operations_journal;
  end if;

  update declarations set note = null where user_id = p_user and note is not null;
  update operations   set close_comment = null where user_id = p_user and close_comment is not null;

  alter table declarations enable trigger declarations_journal;
  if exists (select 1 from pg_trigger where tgname = 'operations_journal') then
    alter table operations enable trigger operations_journal;
  end if;

  if to_regclass('public.journal') is not null then
    update journal set before = before - 'note' - 'close_comment', after = after - 'note' - 'close_comment'
     where user_id = p_user;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'jobs' and column_name = 'note') then   -- ancien Suivi
    execute 'update jobs set note = null where user_id = $1' using p_user;
  end if;
  if to_regclass('public.presence') is not null then execute 'delete from presence where user_id = $1' using p_user; end if;
  if to_regclass('public.chronos_user') is not null then execute 'delete from chronos_user where user_id = $1' using p_user; end if;

  update collaborateurs set display_name = v_label, active = false, anonymized_at = now()
   where user_id = p_user;
  return v_label;
end $$;

revoke all on function anonymize_collaborateur(uuid) from public, anon, authenticated;
grant execute on function anonymize_collaborateur(uuid) to service_role;

select 'départ collaborateur installé' as resultat;
