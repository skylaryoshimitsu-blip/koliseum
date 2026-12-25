-- The Settings page. Both actions take the owner with both sign-in steps.

-- Saves what is given and leaves the rest as it is.
create function public.save_settings(cap numeric default null, model text default null, name text default null) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'Not allowed' using errcode = '42501'; end if;
  if cap is not null and (cap not between 1 and 500 or cap <> trunc(cap)) then
    raise exception 'The limit must be a whole number from $1 to $500';
  end if;
  if length(trim(name)) > 40 then raise exception 'The name can be up to 40 characters'; end if;
  if model is not null then
    -- Held until the end, so the model can't be switched off at the same moment.
    perform 1 from public.chat_models m where m.id = save_settings.model and m.enabled for update;
    if not found then raise exception 'Pick a model that is switched on'; end if;
  end if;
  update public.settings s set value = v.value
    from (values ('chat_monthly_cap_usd', to_jsonb(cap::int)),
                 ('chat_default_model', to_jsonb(save_settings.model)),
                 ('owner_name', to_jsonb(trim(save_settings.name)))) v(key, value)
   where s.key = v.key and v.value is not null;
end $$;

-- Whether a model can be picked in Chat. The default one always can.
create function public.show_chat_model(model text, shown boolean) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform 1 from public.chat_models m where m.id = show_chat_model.model for update;
  if not found then raise exception 'That model is no longer there'; end if;
  if not shown and exists (select 1 from public.settings s
      where s.key = 'chat_default_model' and s.value #>> '{}' = show_chat_model.model) then
    raise exception 'Choose another default model first';
  end if;
  update public.chat_models m set enabled = shown where m.id = show_chat_model.model;
end $$;

revoke all on function public.save_settings(numeric, text, text), public.show_chat_model(text, boolean) from public, anon;
grant execute on function public.save_settings(numeric, text, text), public.show_chat_model(text, boolean) to authenticated;
