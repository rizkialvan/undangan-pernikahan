-- Multi nomor WhatsApp: satu nomor untuk mempelai pria, satu untuk mempelai wanita.
-- Idempotent: aman dijalankan berulang.
alter table guests add column if not exists side varchar(10);

do $$
begin
    alter table guests
        add constraint guests_side_check check (side is null or side in ('pria', 'wanita'));
exception
    when duplicate_object then null;
end $$;

-- Nama kolom 'sender', BUKAN 'session_name': Query::where() framework memakai
-- is_callable(), dan 'session_name' adalah fungsi bawaan PHP sehingga lolos
-- dianggap closure (menyebabkan 500).
alter table wa_messages add column if not exists sender varchar(40) not null default 'default';
drop index if exists wa_messages_session_queue_idx;
create index if not exists wa_messages_sender_queue_idx
    on wa_messages (user_id, sender, status, scheduled_at);

-- Siapkan dua slot sesi untuk setiap akun; pairing tetap dilakukan lewat QR.
insert into wa_sessions (user_id, name, status)
select id, 'pria', 'disconnected' from users
on conflict (user_id, name) do nothing;

insert into wa_sessions (user_id, name, status)
select id, 'wanita', 'disconnected' from users
on conflict (user_id, name) do nothing;

-- Bersihkan kolom lama bila percobaan pertama sempat dibuat.
alter table wa_messages drop column if exists session_name;