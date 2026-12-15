const text = { type: "string" };
const nonEmptyText = { type: "string", minLength: 1 };

function requiredObject(properties) {
  return { type: "object", properties, required: Object.keys(properties) };
}

const SUMMARY_SCHEMA = requiredObject({
  overview: nonEmptyText,
  topics: {
    type: "array",
    items: requiredObject({ topic: nonEmptyText, summary: nonEmptyText, outcome: text }),
  },
  decisions: { type: "array", items: nonEmptyText },
  actionItems: {
    type: "array",
    items: requiredObject({ task: nonEmptyText, owner: text, due: text }),
  },
  openQuestions: { type: "array", items: nonEmptyText },
});

module.exports = { SUMMARY_SCHEMA };
