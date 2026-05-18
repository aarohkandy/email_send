export function buildTestMessage(input: {
  rowNumber: number;
  originalTo: string;
  subject: string;
  body: string;
}) {
  return {
    subject: `[TEST row ${input.rowNumber}] ${input.subject}`,
    body: [
      "TEST SEND ONLY",
      `Original recipient: ${input.originalTo}`,
      "",
      input.body,
    ].join("\n"),
  };
}
