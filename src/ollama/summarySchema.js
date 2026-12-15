const { SummaryError } = require("./client");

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

function invalidField(path, requirement) {
  throw new SummaryError("The model returned an unreadable summary.", "bad_output", `${path} ${requirement}.`);
}

// Check the object, array and string rules used by this schema. Treat strings
// that contain only whitespace as empty before display limits are applied.
function validateField(value, schema, path) {
  switch (schema.type) {
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) invalidField(path, "must be an object");
      for (const key of schema.required) {
        const field = `${path}.${key}`;
        if (!Object.hasOwn(value, key)) invalidField(field, "is required");
        validateField(value[key], schema.properties[key], field);
      }
      break;
    case "array":
      if (!Array.isArray(value)) invalidField(path, "must be an array");
      for (const [index, item] of value.entries()) validateField(item, schema.items, `${path}[${index}]`);
      break;
    case "string":
      if (typeof value !== "string") invalidField(path, "must be a string");
      if (schema.minLength && value.trim().length < schema.minLength) invalidField(path, "must not be blank");
      break;
  }
}

function validateSummaryShape(summary) {
  validateField(summary, SUMMARY_SCHEMA, "summary");
}

module.exports = { SUMMARY_SCHEMA, validateSummaryShape };
