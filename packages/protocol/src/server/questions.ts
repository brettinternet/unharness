import type { QuestionItem, QuestionItemAnswer, QuestionRequest } from "../schemas/questions";

export type QuestionAnswer =
  | {
      ok: true;
      /** Selected option ids in the order the client sent them; empty for a group. */
      optionIds: string[];
      /** The free-form part of the reply; absent when the question does not allow text. */
      text: string | undefined;
      /** A group's answers, one per member in question order; absent for a plain question. */
      answers?: QuestionItemAnswer[];
      /** Text of the echoed user message: selected labels, then the free-form text. */
      messageText: string;
    }
  | { ok: false; detail: string };

interface QuestionReplyInput {
  option_ids?: readonly string[];
  text?: string;
  answers?: readonly { id: string; option_ids?: readonly string[]; text?: string }[];
}

type AnswerableQuestion = Pick<QuestionItem, "options" | "multi_select" | "allow_text">;

/** Validate the selection and free text for one question; `name` identifies it in problems. */
function resolveSelection(
  question: AnswerableQuestion,
  name: string,
  reply: { option_ids?: readonly string[]; text?: string },
): QuestionAnswer {
  const optionIds = [...(reply.option_ids ?? [])];
  const labels: string[] = [];
  for (const [index, optionId] of optionIds.entries()) {
    const option = question.options.find((opt) => opt.id === optionId);
    if (option === undefined) {
      return { ok: false, detail: `Option "${optionId}" is not valid for question "${name}"` };
    }
    if (optionIds.indexOf(optionId) !== index) {
      return { ok: false, detail: `Option "${optionId}" is selected more than once` };
    }
    labels.push(option.label);
  }
  if (optionIds.length > 1 && question.multi_select !== true) {
    return { ok: false, detail: `Question "${name}" accepts a single option` };
  }
  if (optionIds.length === 0 && !question.allow_text) {
    return { ok: false, detail: `Question "${name}" requires selecting a valid option` };
  }
  const text = question.allow_text && reply.text ? reply.text : undefined;
  const messageText = [labels.join(", "), text ?? ""].filter((part) => part !== "").join("\n");
  return { ok: true, optionIds, text, messageText };
}

/** A group reply is complete or rejected: exactly one non-empty answer per member. */
function resolveGroupAnswer(
  questionId: string,
  items: readonly QuestionItem[],
  reply: QuestionReplyInput,
): QuestionAnswer {
  if (reply.option_ids !== undefined || reply.text) {
    return {
      ok: false,
      detail: `Question "${questionId}" is grouped and is answered by answers[]`,
    };
  }
  const given = reply.answers ?? [];
  const unknown = given.find((answer) => !items.some((item) => item.id === answer.id));
  if (unknown !== undefined) {
    return { ok: false, detail: `"${unknown.id}" is not part of question "${questionId}"` };
  }
  if (new Set(given.map((answer) => answer.id)).size !== given.length) {
    return { ok: false, detail: `Question "${questionId}" has a member answered more than once` };
  }

  const answers: QuestionItemAnswer[] = [];
  const blocks: string[] = [];
  for (const item of items) {
    const entry = given.find((answer) => answer.id === item.id);
    const resolved = entry && resolveSelection(item, item.id, entry);
    if (resolved?.ok === false) return resolved;
    if (resolved === undefined || resolved.messageText === "") {
      return { ok: false, detail: `"${item.id}" of question "${questionId}" is not answered` };
    }
    answers.push({
      id: item.id,
      ...(resolved.optionIds.length > 0 ? { option_ids: resolved.optionIds } : {}),
      ...(resolved.text !== undefined ? { text: resolved.text } : {}),
    });
    blocks.push(`${item.header}: ${resolved.messageText}`);
  }
  return { ok: true, optionIds: [], text: undefined, answers, messageText: blocks.join("\n") };
}

/** Validate a `reply_to` answer against its open question (`docs/protocol.md` §6). */
export function resolveQuestionAnswer(
  question: Pick<
    QuestionRequest,
    "question_id" | "options" | "multi_select" | "allow_text" | "questions"
  >,
  reply: QuestionReplyInput,
): QuestionAnswer {
  if (question.questions !== undefined) {
    return resolveGroupAnswer(question.question_id, question.questions, reply);
  }
  if (reply.answers !== undefined) {
    return { ok: false, detail: `Question "${question.question_id}" is not grouped` };
  }
  return resolveSelection(question, question.question_id, reply);
}
