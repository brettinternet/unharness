import type { QuestionRequest } from "../schemas/questions";

export type QuestionAnswer =
  | {
      ok: true;
      /** Selected option ids in the order the client sent them. */
      optionIds: string[];
      /** The free-form part of the reply; absent when the question does not allow text. */
      text: string | undefined;
      /** Text of the echoed user message: selected labels, then the free-form text. */
      messageText: string;
    }
  | { ok: false; detail: string };

/** Validate a `reply_to` answer against its open question (`docs/protocol.md` §6). */
export function resolveQuestionAnswer(
  question: Pick<QuestionRequest, "question_id" | "options" | "multi_select" | "allow_text">,
  reply: { option_ids?: readonly string[]; text?: string },
): QuestionAnswer {
  const optionIds = [...(reply.option_ids ?? [])];
  const labels: string[] = [];
  for (const [index, optionId] of optionIds.entries()) {
    const option = question.options.find((opt) => opt.id === optionId);
    if (option === undefined) {
      return {
        ok: false,
        detail: `Option "${optionId}" is not valid for question "${question.question_id}"`,
      };
    }
    if (optionIds.indexOf(optionId) !== index) {
      return { ok: false, detail: `Option "${optionId}" is selected more than once` };
    }
    labels.push(option.label);
  }
  if (optionIds.length > 1 && question.multi_select !== true) {
    return { ok: false, detail: `Question "${question.question_id}" accepts a single option` };
  }
  if (optionIds.length === 0 && !question.allow_text) {
    return {
      ok: false,
      detail: `Question "${question.question_id}" requires selecting a valid option`,
    };
  }
  const text = question.allow_text && reply.text ? reply.text : undefined;
  const messageText = [labels.join(", "), text ?? ""].filter((part) => part !== "").join("\n");
  return { ok: true, optionIds, text, messageText };
}
