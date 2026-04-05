const { Pool } = require("pg");

const DATABASE_URL = process.env.DATABASE_URL || "";

const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl:
        process.env.PGSSLMODE === "require" || process.env.NODE_ENV === "production"
          ? { rejectUnauthorized: false }
          : false
    })
  : null;

function isDatabaseEnabled() {
  return Boolean(pool);
}

async function query(text, params = []) {
  if (!pool) {
    throw new Error("DATABASE_URL is not configured.");
  }
  return pool.query(text, params);
}

async function listAvailabilitySlots({
  providerId = "",
  startIso = null,
  endIso = null,
  availableOnly = false
} = {}) {
  const clauses = [
    `not exists (
      select 1
      from appointments a
      where a.doctor_id = availability_slots.provider_id
        and a.slot = availability_slots.slot_iso
    )`
  ];
  const params = [];

  if (providerId) {
    params.push(providerId);
    clauses.push(`provider_id = $${params.length}`);
  }

  if (startIso) {
    params.push(startIso);
    clauses.push(`slot_iso >= $${params.length}`);
  }

  if (endIso) {
    params.push(endIso);
    clauses.push(`slot_iso <= $${params.length}`);
  }

  if (availableOnly) {
    clauses.push("is_available = true");
  }

  const where = `where ${clauses.join(" and ")}`;
  const result = await query(
    `
      select id, provider_id as "providerId", slot_iso as "slotIso", is_available as "isAvailable",
             created_at as "createdAt", updated_at as "updatedAt"
      from availability_slots
      ${where}
      order by slot_iso asc
    `,
    params
  );

  return result.rows;
}

async function upsertAvailabilitySlot({ id, providerId, slotIso, isAvailable }) {
  const result = await query(
    `
      insert into availability_slots (id, provider_id, slot_iso, is_available)
      values ($1, $2, $3, $4)
      on conflict (provider_id, slot_iso)
      do update set is_available = excluded.is_available, updated_at = now()
      returning id, provider_id as "providerId", slot_iso as "slotIso", is_available as "isAvailable",
                created_at as "createdAt", updated_at as "updatedAt"
    `,
    [id, providerId, slotIso, isAvailable]
  );

  return result.rows[0];
}

async function updateAvailabilitySlot({ id, isAvailable }) {
  const result = await query(
    `
      update availability_slots
      set is_available = $2, updated_at = now()
      where id = $1
      returning id, provider_id as "providerId", slot_iso as "slotIso", is_available as "isAvailable",
                created_at as "createdAt", updated_at as "updatedAt"
    `,
    [id, isAvailable]
  );

  return result.rows[0] || null;
}

async function findAppointmentByDoctorAndSlot({ doctorId, slotIso }) {
  const result = await query(
    `
      select id, session_id as "sessionId", doctor_id as "doctorId", slot as "slotIso",
             patient_first_name as "patientFirstName", patient_last_name as "patientLastName",
             patient_dob as "patientDob", patient_phone as "patientPhone",
             patient_email as "patientEmail", reason, sms_opt_in as "smsOptIn",
             created_at as "createdAt"
      from appointments
      where doctor_id = $1 and slot = $2
      limit 1
    `,
    [doctorId, slotIso]
  );

  return result.rows[0] || null;
}

async function createAppointment({
  id,
  sessionId,
  doctorId,
  slotIso,
  patient,
  reason,
  smsOptIn
}) {
  try {
    const result = await query(
      `
        insert into appointments (
          id, session_id, doctor_id, slot,
          patient_first_name, patient_last_name, patient_dob,
          patient_phone, patient_email, reason, sms_opt_in
        )
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        returning id, session_id as "sessionId", doctor_id as "doctorId", slot as "slotIso",
                  patient_first_name as "patientFirstName", patient_last_name as "patientLastName",
                  patient_dob as "patientDob", patient_phone as "patientPhone",
                  patient_email as "patientEmail", reason, sms_opt_in as "smsOptIn",
                  created_at as "createdAt"
      `,
      [
        id,
        sessionId,
        doctorId,
        slotIso,
        patient.firstName,
        patient.lastName,
        patient.dob,
        patient.phone,
        patient.email,
        reason,
        smsOptIn
      ]
    );

    return { ok: true, appointment: result.rows[0] };
  } catch (error) {
    if (error && error.code === "23505") {
      return { ok: false, conflict: true, error };
    }
    throw error;
  }
}

module.exports = {
  createAppointment,
  findAppointmentByDoctorAndSlot,
  isDatabaseEnabled,
  listAvailabilitySlots,
  upsertAvailabilitySlot,
  updateAvailabilitySlot,
  query
};
