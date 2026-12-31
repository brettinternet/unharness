import { ProblemDetailsSchema } from "../../schemas/common";
import type { QuestionRequest } from "../../schemas/questions";
import { AttentionResponseSchema } from "../../schemas/sessions";
import { assert, CheckSkipError, type ConformanceContext, generateUuidV7 } from "../context";

export async function runQuestionChecks(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "questions.option_ids",
    "Question answers carry option_ids[]; unknown, duplicate, and surplus single-select ids are rejected",
    async () => {
      if (!ctx.info?.capabilities.questions) {
        throw new CheckSkipError("Backend does not advertise questions capability");
      }

      const findQuestion = async (multiSelect: boolean): Promise<QuestionRequest | undefined> => {
        const res = await fetch(ctx.apiUrl("/attention"), { headers: ctx.bearerHeaders() });
        assert(res.status === 200, `GET /attention failed: HTTP ${res.status}`);
        return AttentionResponseSchema.parse(await res.json()).open_questions.find(
          (q) => (q.multi_select === true) === multiSelect && q.options.length >= 2,
        );
      };

      const answered: string[] = [];
      for (const multiSelect of [false, true]) {
        let question = await findQuestion(multiSelect);
        if (question === undefined && ctx.options.createQuestion !== undefined) {
          await ctx.options.createQuestion(ctx.sessionId, { multiSelect });
          question = await findQuestion(multiSelect);
        }
        if (question === undefined) continue;

        const [first, second] = question.options.map((option) => option.id);
        assert(first !== undefined && second !== undefined, "Question needs two options");
        const url = ctx.apiUrl(`/sessions/${encodeURIComponent(question.session_id)}/messages`);
        const answer = (optionIds: string[]) =>
          fetch(url, {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              reply_to: question.question_id,
              option_ids: optionIds,
            }),
          });

        const rejected: Array<[string, string[]]> = [
          ["unknown", ["__invalid_conformance_option__"]],
          ["duplicate", [first, first]],
        ];
        if (!multiSelect) rejected.push(["two ids on single-select", [first, second]]);
        for (const [label, optionIds] of rejected) {
          const res = await answer(optionIds);
          assert(
            res.status === 400,
            `${label} option_ids returned HTTP ${res.status}, expected 400`,
          );
          const problem = ProblemDetailsSchema.parse(await res.json());
          assert(problem.code === "invalid_request", `${label} option_ids: code "${problem.code}"`);
        }

        const accepted = await answer(multiSelect ? [first, second] : [first]);
        assert(accepted.status === 202, `Valid option_ids returned HTTP ${accepted.status}`);
        const late = await answer([first]);
        assert(late.status === 409, `Answering a closed question returned HTTP ${late.status}`);
        const closed = ProblemDetailsSchema.parse(await late.json());
        assert(closed.code === "question_closed", `Closed question: code "${closed.code}"`);
        answered.push(multiSelect ? "multi-select" : "single-select");
      }

      if (answered.length === 0) {
        throw new CheckSkipError("No open question with two options; pass createQuestion");
      }
      return `answered ${answered.join(" and ")}`;
    },
  );
}
