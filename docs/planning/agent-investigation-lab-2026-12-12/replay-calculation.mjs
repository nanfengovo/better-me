// Fixed synthetic transcript, not a live model or a source of production code.
// Re-execute the previously generated tool on both original and unseen inputs.
import assert from "node:assert/strict";
import { executeTransform } from "../../../apps/agent-host/src/capabilities/sandbox.ts";
import { generated, testDesignProtocol } from "../../../apps/agent-host/src/kernel/chat-investigation-protocol.ts";

assert.equal(process.argv.length, 2, "This replay only accepts its own synthetic fixture.");
const transcript = {
  "examples": {
    "rule": "每个测试输入含一个字符串。按空白字符分隔所有原文片段，将每个十进制整数按原值累加，保留正负号和重复项，输出总和的十进制整数文本。",
    "checks": [
      {
        "passages": [
          "1 2 3"
        ],
        "expected": "6"
      },
      {
        "passages": [
          "2 3 4"
        ],
        "expected": "9"
      }
    ]
  },
  "builder": {
    "source": "function(passages){let total=0n;for(const passage of passages){for(const token of passage.split(/\\s+/)){if(/^[+-]?\\d+$/.test(token)) total+=BigInt(token);}}return total.toString(10);}"
  }
};
const { checks } = testDesignProtocol.schema.parse(transcript.examples);
const { source } = generated.parse(transcript.builder);
const run = async passages => String(await executeTransform(source, passages, AbortSignal.timeout(5000)));
for (const check of checks) assert.equal(await run(check.passages), check.expected);
const records = [
  [138,57,39,84,176,59,113,64,131,127,91,129],
  [210,89,13,84,22,6,35,119,231,73],
  [-17, 4, 4, 13, 0, 0, 5],
  [109, 110, -5, -5, 1, -12, 3],
];
const results = [];
for (const [i, values] of records.entries()) {
  const expected = values.reduce((total, next) => total + BigInt(next), 0n).toString();
  const text = values.join([" ", " ", "\t", "  \n"][i]);
  const actual = await run([text]);
  assert.equal(actual, expected);
  assert.equal(await run([text]), actual);
  results.push({ sample: i + 1, expected, actual });
}
// Negative control. Deterministic and matches both original answers, but
// ignores negative numbers and fails the new signed-input cases.
const flawed = "function(passages){return passages.join(' ').match(/[0-9]+/g).reduce((n,x)=>n+Number(x),0)}";
for (const [i,row] of records.entries()) {
  const value = await executeTransform(flawed, [row.join(" ")], AbortSignal.timeout(5000));
  assert.equal(String(value) === results[i].expected, i < 2);
}
console.log(JSON.stringify({ mode:"offline replay", checks:checks.length, results, caughtFault:true }));
