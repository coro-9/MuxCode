/** Evaluation only; not imported by application code.
 * SPDX-License-Identifier: Apache-2.0
 * Adapted from SGLang MiniCPM5Detector regex fallback:
 * https://github.com/sgl-project/sglang/blob/0665102ce5e2786ec569dc22c017f2f898a94313/python/sglang/srt/function_call/minicpm5_detector.py
 * Reviewed upstream Git blob: 6e3e041c3b5c3be7b75a2b2a9c6185a7522215b2.
 * SGLang contributors. Full license: minicpm-parser-candidate.LICENSE.
 * Changes: one complete call only, reject prose/duplicates/unknown fields, JSON-only
 * numeric coercion; omit Python literal evaluation, streaming and lxml recovery.
 */
import {
  validateTool,
  type ToolIntent,
} from "../../apps/desktop/src/main/muxboost/tools.js";
export function parseMiniCpmCandidate(text: string): ToolIntent {
  if (text.length > 4000) throw Error("XML_CALL_BUDGET");
  const block =
    /^\s*<function\s+name=['"]([^'"]+)['"]\s*>([\s\S]*?)<\/function>\s*$/.exec(
      text,
    );
  if (!block) throw Error("XML_ONE_COMPLETE_CALL_REQUIRED");
  let body = block[2].trim();
  if (body.startsWith("<arguments>") && body.endsWith("</arguments>"))
    body = body.slice(11, -12).trim();
  const arguments_: Record<string, unknown> = {};
  let consumed = 0;
  const pattern = /<param\s+name=['"]([^'"]+)['"]>([\s\S]*?)<\/param>/g;
  for (const match of body.matchAll(pattern)) {
    if (body.slice(consumed, match.index).trim())
      throw Error("XML_UNPARSED_CONTENT");
    const name = match[1];
    if (Object.hasOwn(arguments_, name)) throw Error("XML_DUPLICATE_ARGUMENT");
    let value = match[2].trim();
    if (value.startsWith("<![CDATA[") && value.endsWith("]]>"))
      value = value.slice(9, -3);
    arguments_[name] = ["limit", "lineStart", "lineEnd"].includes(name)
      ? JSON.parse(value)
      : value;
    consumed = match.index! + match[0].length;
  }
  if (body.slice(consumed).trim()) throw Error("XML_UNPARSED_CONTENT");
  return validateTool({ tool: block[1].trim(), arguments: arguments_ });
}
