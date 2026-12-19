import { canonicalJson, computeActionHash } from "./action-hash";

export interface JcsVector {
  name: string;
  input: unknown;
  expected: string;
}

export interface JcsVectorFile {
  description: string;
  vectors: JcsVector[];
}

export interface ActionHashVector {
  name: string;
  tool_name: string;
  args: unknown;
  canonical_args: string;
  action_hash: string;
}

export interface ActionHashTamperVector {
  name: string;
  tool_name: string;
  args: unknown;
  expected_action_hash: string;
}

export interface ActionHashVectorFile {
  description: string;
  vectors: ActionHashVector[];
  tamper_vectors: ActionHashTamperVector[];
}

const JCS_VECTOR_INPUTS: ReadonlyArray<{ name: string; input: unknown }> = [
  {
    name: "sorts object keys recursively by UTF-16 code unit order (surrogate before PUA)",
    input: {
      z: 1,
      a: { b: true, a: null },
      "\uE000": "private-use",
      "\uD83D\uDE00": "emoji-surrogate",
      m: [3, 2, { y: "two", x: "one" }],
    },
  },
  {
    name: "empty object",
    input: {},
  },
  {
    name: "empty array",
    input: [],
  },
  {
    name: "primitive null",
    input: null,
  },
  {
    name: "primitive booleans in array",
    input: [true, false],
  },
  {
    name: "numbers and formatting",
    input: {
      int: 42,
      neg: -17,
      zero: 0,
      frac: 0.25,
      sci_small: 1e-7,
      sci_large: 1e21,
    },
  },
  {
    name: "Unicode text and control character escaping",
    input: {
      cafe: "caf\u00E9",
      em_dash: "\u2014",
      snowman: "\u2603",
      controls: 'line1\nline2\t"quoted"\\slash',
    },
  },
];

const ACTION_HASH_VECTOR_INPUTS: ReadonlyArray<{
  name: string;
  tool_name: string;
  args: unknown;
}> = [
  {
    name: "empty args object",
    tool_name: "calendar_delete",
    args: {},
  },
  {
    name: "email send with unsorted keys and nested arrays",
    tool_name: "mail_send",
    args: {
      subject: "Thursday",
      body: "See you at 3pm.\nBest,\nAlex",
      to: ["pat@example.com"],
      cc: [],
      urgent: false,
    },
  },
  {
    name: "Unicode text and nested objects",
    tool_name: "notes_write",
    args: {
      path: "inbox/caf\u00E9.md",
      metadata: { tags: ["work", "draft"], priority: 2, archived: null },
      content: "Line 1 \u2014 \u2603",
    },
  },
  {
    name: "numbers and booleans",
    tool_name: "schedule_update",
    args: { enabled: true, interval_sec: 300, jitter: 0.25, offset: 0 },
  },
  {
    name: "fixed mail_send vector",
    tool_name: "mail_send",
    args: { to: ["pat@example.com"], body: "hi" },
  },
  {
    name: "fixed mail_send vector with reordered keys",
    tool_name: "mail_send",
    args: { body: "hi", to: ["pat@example.com"] },
  },
  {
    name: "UTF-16 surrogate vs PUA key order in args",
    tool_name: "policy_check",
    args: { "\uE000": "private-use", "\uD83D\uDE00": "emoji-surrogate" },
  },
];

export async function generateJcsVectorFile(): Promise<JcsVectorFile> {
  return {
    description:
      "RFC 8785 JSON Canonicalization Scheme (JCS) test vectors shared by all USP clients.",
    vectors: JCS_VECTOR_INPUTS.map((entry) => ({
      name: entry.name,
      input: entry.input,
      expected: canonicalJson(entry.input),
    })),
  };
}

export async function generateActionHashVectorFile(): Promise<ActionHashVectorFile> {
  const vectors: ActionHashVector[] = [];
  for (const entry of ACTION_HASH_VECTOR_INPUTS) {
    vectors.push({
      name: entry.name,
      tool_name: entry.tool_name,
      args: entry.args,
      canonical_args: canonicalJson(entry.args),
      action_hash: await computeActionHash(entry.tool_name, entry.args),
    });
  }

  const fixedHash = await computeActionHash("mail_send", {
    to: ["pat@example.com"],
    body: "hi",
  });

  const tamper_vectors: ActionHashTamperVector[] = [
    {
      name: "tampered args value",
      tool_name: "mail_send",
      args: { to: ["mallory@example.com"], body: "hi" },
      expected_action_hash: fixedHash,
    },
    {
      name: "tampered tool name",
      tool_name: "mail_draft",
      args: { to: ["pat@example.com"], body: "hi" },
      expected_action_hash: fixedHash,
    },
  ];

  return {
    description:
      'USP content-bound approval hash vectors: "sha256:" + hex(SHA-256(UTF8(tool_name) || 0x00 || UTF8(JCS(args)))).',
    vectors,
    tamper_vectors,
  };
}

export async function generateVectorFiles(): Promise<Map<string, string>> {
  const [jcs, actionHash] = await Promise.all([
    generateJcsVectorFile(),
    generateActionHashVectorFile(),
  ]);
  const files = new Map<string, string>();
  files.set("jcs.json", `${JSON.stringify(jcs, null, 2)}\n`);
  files.set("action-hash.json", `${JSON.stringify(actionHash, null, 2)}\n`);
  return files;
}
