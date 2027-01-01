import { ProblemDetailsSchema } from "../../schemas/common";
import type { QuestionItemAnswer, QuestionRequest } from "../../schemas/questions";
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

  await ctx.recordCheck(
    "questions.group",
    "A grouped question is answered, dismissed, and expired as one unit; incomplete replies are rejected",
    async () => {
      if (!ctx.info?.capabilities.questions) {
        throw new CheckSkipError("Backend does not advertise questions capability");
      }

      const listOpen = async (): Promise<QuestionRequest[]> => {
        const res = await fetch(ctx.apiUrl("/attention"), { headers: ctx.bearerHeaders() });
        assert(res.status === 200, `GET /attention failed: HTTP ${res.status}`);
        return AttentionResponseSchema.parse(await res.json()).open_questions;
      };
      const openGroup = async (): Promise<QuestionRequest | undefined> => {
        const found = (await listOpen()).find((q) => q.questions !== undefined);
        if (found !== undefined || ctx.options.createQuestionGroup === undefined) return found;
        await ctx.options.createQuestionGroup(ctx.sessionId);
        const created = (await listOpen()).find((q) => q.questions !== undefined);
        assert(created !== undefined, "createQuestionGroup opened no grouped question");
        return created;
      };

      const group = await openGroup();
      if (group === undefined) {
        throw new CheckSkipError("No open grouped question; pass createQuestionGroup");
      }
      const answersFor = (question: QuestionRequest): QuestionItemAnswer[] =>
        (question.questions ?? []).map((item) => {
          const [option] = item.options;
          return option === undefined
            ? { id: item.id, text: "Conformance answer" }
            : { id: item.id, option_ids: [option.id] };
        });
      const reply = (
        question: Pick<QuestionRequest, "session_id" | "question_id">,
        body: Record<string, unknown>,
      ) =>
        fetch(ctx.apiUrl(`/sessions/${encodeURIComponent(question.session_id)}/messages`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            reply_to: question.question_id,
            ...body,
          }),
        });
      const expectProblem = async (
        res: Response,
        status: number,
        code: string,
        label: string,
      ): Promise<void> => {
        assert(res.status === status, `${label} returned HTTP ${res.status}, expected ${status}`);
        const problem = ProblemDetailsSchema.parse(await res.json());
        assert(problem.code === code, `${label}: code "${problem.code}", expected "${code}"`);
      };

      const complete = answersFor(group);
      const [first, ...rest] = complete;
      assert(first !== undefined, "Grouped question has no members");
      const rejected: Array<[string, Record<string, unknown>]> = [
        ["A reply missing a member", { answers: rest }],
        ["An unknown member id", { answers: [...rest, { ...first, id: "__unknown__" }] }],
        ["A member answered twice", { answers: [...complete, first] }],
        [
          "An unknown option id",
          { answers: [{ id: first.id, option_ids: ["__unknown__"] }, ...rest] },
        ],
        ["An empty member answer", { answers: [{ id: first.id }, ...rest] }],
        ["A plain text reply", { text: "Conformance answer" }],
      ];
      for (const [label, body] of rejected) {
        await expectProblem(await reply(group, body), 400, "invalid_request", label);
      }
      assert(
        (await listOpen()).some((q) => q.question_id === group.question_id),
        "A rejected reply closed the grouped question",
      );
      const accepted = await reply(group, { answers: complete });
      assert(accepted.status === 202, `A complete reply returned HTTP ${accepted.status}`);
      await expectProblem(
        await reply(group, { answers: complete }),
        409,
        "question_closed",
        "A second complete reply",
      );
      const verified = ["answered"];

      if (ctx.info.capabilities.dismiss_question && ctx.options.createQuestionGroup) {
        const dismissed = await openGroup();
        assert(dismissed !== undefined, "No grouped question to dismiss");
        const res = await fetch(
          ctx.apiUrl(
            `/sessions/${encodeURIComponent(dismissed.session_id)}/questions/${encodeURIComponent(dismissed.question_id)}`,
          ),
          { method: "DELETE", headers: ctx.bearerHeaders() },
        );
        assert(res.status === 204, `Dismissing a grouped question returned HTTP ${res.status}`);
        await expectProblem(
          await reply(dismissed, { answers: answersFor(dismissed) }),
          409,
          "question_closed",
          "Answering a dismissed group",
        );
        verified.push("dismissed");
      }

      if (ctx.options.createExpiredQuestionGroup) {
        const { question_id } = await ctx.options.createExpiredQuestionGroup(ctx.sessionId);
        const expired = { session_id: ctx.sessionId, question_id };
        await expectProblem(
          await reply(expired, { answers: complete }),
          409,
          "question_closed",
          "Answering an expired group",
        );
        assert(
          !(await listOpen()).some((q) => q.question_id === question_id),
          "An expired grouped question is still open",
        );
        verified.push("expired");
      }
      return verified.join(", ");
    },
  );
}
