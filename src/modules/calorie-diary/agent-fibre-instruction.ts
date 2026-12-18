/**
 * The answer to an agent that calls the entry endpoint the old way, without fibre. It is a normal 200 response and not
 * an error, so an agent that only reads the body sees at once that the endpoint changed and what to send. Nothing is
 * stored for the call, so the same Idempotency-Key may be used again with the corrected body.
 */
export const AGENT_FIBRE_REQUIRED_STATUS = "fibre_required";

export function agentFibreInstruction(): Record<string, unknown> {
  return {
    written: false,
    status: AGENT_FIBRE_REQUIRED_STATUS,
    message: "Nothing was saved. This endpoint changed: every entry must now state dietary fibre in grams (fibreG).",
    instruction: [
      "Send the same request again with one more field, fibreG: the dietary fibre of the whole intake in grams, as a number >= 0.",
      "Estimate it the way you estimate calories, protein, fat and carbs. Use 0 only when the food really has no fibre.",
      "Do not leave it out, and do not send null: both get this answer again. Keep your Idempotency-Key: nothing was stored for this call.",
    ].join(" "),
    required: ["name", "quickReason", "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"],
    optional: ["date (YYYY-MM-DD, default today)", "mealSlot (breakfast | lunch | dinner | snack, default snack)"],
    example: {
      quickReason: "unidentified_dish",
      name: "Oatmeal with banana",
      mealSlot: "breakfast",
      caloriesKcal: 320,
      proteinG: 10,
      fatG: 6,
      carbsG: 58,
      fibreG: 7,
    },
  };
}
