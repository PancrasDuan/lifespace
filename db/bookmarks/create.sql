begin;
create schema bookmarks;
revoke all on schema bookmarks from public, anon, authenticated, service_role;

create table bookmarks.links (
  owner_id uuid not null,
  id uuid not null,
  revision uuid not null,
  url text not null,
  title text not null,
  tags text[] not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, id),
  unique (owner_id, url)
);
create table bookmarks.receipts (
  owner_id uuid not null,
  request_id uuid not null,
  digest bytea not null,
  primary key (owner_id, request_id)
);
alter table bookmarks.links enable row level security;
alter table bookmarks.receipts enable row level security;

create function public.bookmarks_list(p_owner uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'revision', revision, 'url', url, 'title', title, 'tags', tags
  ) order by created_at desc, id), '[]') from bookmarks.links where owner_id = p_owner;
$$;

create function public.bookmarks_commit(p_owner uuid, p_request uuid, p_change jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  fingerprint bytea := sha256(convert_to(p_change::text, 'UTF8'));
  link_id uuid := (p_change->>'id')::uuid;
  expected uuid := (p_change->>'revision')::uuid;
  labels text[] := array(select jsonb_array_elements_text(p_change->'tags'));
begin
  insert into bookmarks.receipts values (p_owner, p_request, fingerprint)
    on conflict do nothing;
  if not found then
    if exists (select from bookmarks.receipts where owner_id=p_owner and request_id=p_request and digest=fingerprint)
      then return 'ok'; end if;
    return 'conflict';
  end if;
  case p_change->>'action'
    when 'create' then
      insert into bookmarks.links(owner_id,id,revision,url,title,tags)
        values(p_owner,gen_random_uuid(),p_request,p_change->>'url',p_change->>'title',labels);
    when 'edit' then
      update bookmarks.links set url=p_change->>'url', title=p_change->>'title', tags=labels, revision=p_request
        where owner_id=p_owner and id=link_id and revision=expected;
    when 'delete' then
      delete from bookmarks.links where owner_id=p_owner and id=link_id and revision=expected;
    else raise exception 'invalid action';
  end case;
  if not found then raise no_data_found; end if;
  return 'ok';
exception
  when no_data_found then return 'conflict';
  when unique_violation then return 'duplicate';
end;
$$;
revoke all on function public.bookmarks_list(uuid), public.bookmarks_commit(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.bookmarks_list(uuid), public.bookmarks_commit(uuid,uuid,jsonb) to service_role;
commit;
