create table if not exists availability_slots (
  id text primary key,
  provider_id text not null,
  slot_iso timestamptz not null,
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, slot_iso)
);

create index if not exists availability_slots_provider_slot_idx
  on availability_slots (provider_id, slot_iso);

create table if not exists appointments (
  id text primary key,
  session_id text not null,
  doctor_id text not null,
  slot timestamptz not null,
  patient_first_name text not null,
  patient_last_name text not null,
  patient_dob text not null,
  patient_phone text not null,
  patient_email text not null,
  reason text not null,
  sms_opt_in boolean not null default false,
  created_at timestamptz not null default now(),
  unique (doctor_id, slot)
);

create index if not exists appointments_doctor_slot_idx
  on appointments (doctor_id, slot);
