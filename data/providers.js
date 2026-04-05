const officeLocations = [
  {
    name: "Kyron Medical Downtown",
    address: "1250 Woodward Ave, Suite 410, Detroit, MI 48226",
    hours: "Mon-Thu 8:00 AM-6:00 PM, Fri 8:00 AM-4:00 PM"
  },
  {
    name: "Kyron Medical North Campus",
    address: "2100 Crooks Rd, Troy, MI 48084",
    hours: "Mon-Fri 7:30 AM-5:30 PM"
  },
  {
    name: "Kyron Medical Lakeside",
    address: "4888 Hall Rd, Shelby Township, MI 48317",
    hours: "Tue-Sat 8:30 AM-5:00 PM"
  }
];

const providerTemplates = [
  {
    id: "park",
    name: "Dr. Elena Park",
    specialty: "Hand & Wrist",
    bodyPart: "hand and wrist",
    focus: ["hand", "wrist", "thumb", "finger", "forearm", "elbow", "carpal tunnel"],
    days: [1, 3],
    times: ["09:00", "10:30", "13:30", "15:00"],
    office: officeLocations[0].name
  },
  {
    id: "vale",
    name: "Dr. Marcus Vale",
    specialty: "Knee & Lower Leg",
    bodyPart: "knee and lower leg",
    focus: ["knee", "leg", "shin", "calf", "ankle", "foot", "hip"],
    days: [2, 4],
    times: ["08:30", "10:00", "11:30", "14:00", "15:30"],
    office: officeLocations[1].name
  },
  {
    id: "rahman",
    name: "Dr. Sofia Rahman",
    specialty: "Back & Spine",
    bodyPart: "back and spine",
    focus: ["back", "spine", "neck", "shoulder", "upper back", "lower back", "sciatica"],
    days: [2, 5],
    times: ["09:15", "10:45", "13:00", "16:00"],
    office: officeLocations[2].name
  },
  {
    id: "chen",
    name: "Dr. Avery Chen",
    specialty: "Eye & Vision",
    bodyPart: "eye and vision",
    focus: ["eye", "vision", "eyelid", "retina", "blurred vision", "red eye", "glaucoma"],
    days: [1, 4],
    times: ["08:45", "10:15", "12:45", "14:15"],
    office: officeLocations[0].name
  }
];

module.exports = {
  officeLocations,
  providerTemplates
};
