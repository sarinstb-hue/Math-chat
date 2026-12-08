begin;

create table if not exists public.math_chat_profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    display_name text not null check (char_length(trim(display_name)) between 1 and 80)
);

create table if not exists public.math_chat_messages (
    id bigint generated always as identity primary key,
    sender_id uuid not null references public.math_chat_profiles(id) on delete cascade,
    recipient_id uuid not null references public.math_chat_profiles(id) on delete cascade,
    body text not null default '' check (char_length(body) <= 16000),
    photo text check (
        char_length(photo) <= 450000
        and photo ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$'
    ),
    has_photo boolean generated always as (photo is not null) stored,
    created_at timestamptz not null default now(),
    check (sender_id <> recipient_id),
    check (char_length(trim(body)) > 0 or photo is not null)
);

create index if not exists math_chat_participants_idx
    on public.math_chat_messages (sender_id, recipient_id, id);

alter table public.math_chat_profiles enable row level security;
alter table public.math_chat_messages enable row level security;

revoke all on public.math_chat_profiles, public.math_chat_messages from public, anon, authenticated;
grant select on public.math_chat_profiles, public.math_chat_messages to authenticated;
grant insert (id, display_name) on public.math_chat_profiles to authenticated;
grant insert (sender_id, recipient_id, body, photo) on public.math_chat_messages to authenticated;

drop policy if exists math_chat_read_profiles on public.math_chat_profiles;
create policy math_chat_read_profiles on public.math_chat_profiles
    for select to authenticated using (true);

drop policy if exists math_chat_create_profile on public.math_chat_profiles;
create policy math_chat_create_profile on public.math_chat_profiles
    for insert to authenticated with check ((select auth.uid()) = id);

drop policy if exists math_chat_read_messages on public.math_chat_messages;
create policy math_chat_read_messages on public.math_chat_messages
    for select to authenticated using ((select auth.uid()) in (sender_id, recipient_id));

drop policy if exists math_chat_send_message on public.math_chat_messages;
create policy math_chat_send_message on public.math_chat_messages
    for insert to authenticated with check ((select auth.uid()) = sender_id);

commit;
