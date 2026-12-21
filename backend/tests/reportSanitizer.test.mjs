import assert from "node:assert/strict";
import test from "node:test";
import { isHtmlReport, sanitizeReportContent, visibleReportText } from "../dist/services/reportSanitizer.js";

test("plain-text reports and mathematical comparisons pass through unchanged", () => {
  const legacy = "TECHNIQUE:\nAxial T1/T2\n\nFINDINGS:\nLesion < 5 mm in diameter; > 2 cm from cortex.\n\nIMPRESSION:\nNormal.";
  assert.equal(isHtmlReport(legacy), false);
  assert.equal(sanitizeReportContent(legacy), legacy);
  assert.equal(visibleReportText(legacy).includes("Lesion < 5 mm"), true);
});

test("allowed HTML formatting tags are preserved and attributes are stripped", () => {
  const dirty = '<h3 class="x" onclick="evil()">FINDINGS</h3><p style="color:red">Normal <b>brain</b> and <i>stem</i> with <u>intact</u> cortex.</p><ul><li data-x="1">Item 1</li><li>Item 2<br/>line 2</li></ul>';
  const clean = sanitizeReportContent(dirty);
  assert.equal(
    clean,
    "<h3>FINDINGS</h3><p>Normal <strong>brain</strong> and <em>stem</em> with <u>intact</u> cortex.</p><ul><li>Item 1</li><li>Item 2<br>line 2</li></ul>",
  );
  assert.equal(visibleReportText(clean).includes("Normal brain"), true);
});

test("script, style, iframe, svg and event handlers are completely stripped", () => {
  const xss = '<p>Safe text</p><script>alert(1)</script><style>body{display:none}</style><iframe src="https://evil.test"></iframe><svg onload="alert(2)"><circle /></svg><a href="javascript:alert(3)">click</a>';
  const clean = sanitizeReportContent(xss);
  assert.equal(clean, "<p>Safe text</p>click");
  assert.equal(clean.includes("script"), false);
  assert.equal(clean.includes("iframe"), false);
  assert.equal(clean.includes("javascript:"), false);
  assert.equal(clean.includes("onload"), false);
});

test("empty HTML markup yields empty visible text", () => {
  const empty = "<p><br></p><h3>  </h3><ul><li>&nbsp;</li></ul>";
  assert.equal(visibleReportText(sanitizeReportContent(empty)), "");
});
