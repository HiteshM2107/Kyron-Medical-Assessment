require("dotenv").config();

const crypto = require("crypto");
const { providerTemplates } = require("../data/providers");
const { query } = require("../data/db");

function generateTemplateSlots() {
  const slots = [];
  const today = new Date();

  for (let dayOffset = 1; dayOffset <= 45; dayOffset += 1) {
    const date = new Date(today);
    date.setDate(today.getDate() + dayOffset);

    for (const provider of providerTemplates) {
      if (!provider.days.includes(date.getDay())) continue;

      for (const time of provider.times) {
        const [hours, minutes] = time.split(":").map(Number);
        const slotDate = new Date(date);
        slotDate.setHours(hours, minutes, 0, 0);
        slots.push({
          id: crypto.randomUUID(),
          providerId: provider.id,
          slotIso: slotDate.toISOString(),
          isAvailable: true
        });
      }
    }
  }

  return slots;
}

async function main() {
  const slots = generateTemplateSlots();

  for (const slot of slots) {
    await query(
      `
        insert into availability_slots (id, provider_id, slot_iso, is_available)
        values ($1, $2, $3, $4)
        on conflict (provider_id, slot_iso)
        do update set updated_at = now()
      `,
      [slot.id, slot.providerId, slot.slotIso, slot.isAvailable]
    );
  }

  console.log(`Seeded ${slots.length} availability rows.`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
