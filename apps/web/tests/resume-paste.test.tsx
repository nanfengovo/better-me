import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import type { FactBase, LlmConfig } from "@better-me/core";

const css = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context);
} });
const dom = new Window({ url: "http://resume-paste.invalid" });
const React = await import("react");
let requests = 0;
let closeCount = 0;
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement, Element: dom.Element,
  React, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => { requests++; throw new Error("Unexpected network request"); },
};
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ResumeImportModal } = await import("../src/components/ResumeImportModal.tsx");
const config: LlmConfig = { provider: "openai-compatible", baseUrl: "https://model.invalid/v1", apiKey: "", model: "fixture", temperature: 0 };
const resume = "姓名：合成样本\n工作经历\n2022.01 - 2024.03 虚构科技公司 | 软件工程师\n维护示例系统。";
const imports: { facts: FactBase; text: string; name: string }[] = [];
let root: ReturnType<typeof createRoot> | undefined;
async function show(locale: "zh" | "en" = "zh", isOpen = true, apiKey = "") {
  if (!root) {
    const host = dom.document.createElement("main");
    dom.document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale, theme: "light" }}>
      <ResumeImportModal isOpen={isOpen} llmConfig={{ ...config, apiKey }} onClose={() => { closeCount++; }}
        onImportSuccess={(facts, text, name) => { imports.push({ facts, text, name }); }}
        onOpenAiConfig={() => assert.fail("Offline import must not open model settings")} />
    </UiPreferencesProvider>,
  ));
}
function button(label: string) {
  const target = [...dom.document.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
  assert.ok(target, `Missing button ${label}`);
  return target;
}
async function click(label: string) { await act(async () => button(label).click()); }
function editor() {
  const textarea = dom.document.querySelector("textarea");
  assert.ok(textarea);
  return textarea;
}
async function edit(text: string) {
  await act(async () => {
    const target = editor();
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(target, text);
    target.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
}
async function chooseFile(file: File) {
  await act(async () => {
    const input = dom.document.querySelector('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  imports.length = 0;
  closeCount = 0;
  assert.equal(requests, 0);
});
after(() => {
  css.deregister();
  dom.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("paste validates without truncating, keeps Enter for lines, and previews without sending to a configured model", async () => {
  await show("en", true, "synthetic-key");
  await click("Paste resume text");
  const target = editor();
  assert.equal(dom.document.activeElement, target);
  assert.equal(dom.document.querySelector(`label[for="${target.id}"]`)?.textContent, "Resume text");
  assert.ok(button("Continue to preview").disabled);
  await edit(" \t\n ");
  assert.ok(button("Parse with offline rules").disabled);
  assert.match(dom.document.body.textContent!, /Paste your resume text/);
  await edit("x".repeat(64_001));
  assert.ok(button("Continue to preview").disabled);
  assert.ok(button("Parse with offline rules").disabled);
  assert.equal(target.value.length, 64_001);
  assert.equal(target.getAttribute("aria-invalid"), "true");
  assert.match(dom.document.body.textContent!, /64,001 \/ 64,000 characters/);
  await edit(resume);
  await act(async () => { target.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  assert.equal(editor().value, resume);
  await act(async () => { target.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })); });
  assert.equal(dom.document.querySelector("pre")?.textContent, resume);
  assert.ok(button("Start AI parsing"));
  assert.ok(button("Parse with offline rules"));
  assert.equal(imports.length, 0);
  await click("Parse with offline rules");
  assert.match(dom.document.body.textContent!, /all resume versions/);
  assert.match(dom.document.body.textContent!, /Offline rules leave missing details blank/);
  assert.equal(imports.length, 0);
});

test("offline paste requires review and carries the exact source without a previous file date", async () => {
  await show();
  await chooseFile(new File(["先前文件"], "older.txt", { lastModified: 1_700_000_000_000 }));
  await click("重新上传");
  await click("粘贴简历文本");
  const text = "  " + resume + "\n证书\n模拟认证\n";
  await edit(text);
  await click("使用离线规则解析");
  assert.match(dom.document.body.textContent!, /所有简历版本/);
  assert.equal(dom.document.querySelector("pre")?.textContent, text);
  await act(async () => {
    button("确认替换简历并选择下一步").dispatchEvent(new dom.MouseEvent("click", { bubbles: true, detail: 2 }));
  });
  assert.equal(imports.length, 0);
  await click("确认替换简历并选择下一步");
  assert.equal(imports.length, 1);
  const { facts, name, text: imported } = imports[0]!;
  assert.equal(imported, text);
  assert.match(name, /粘贴/);
  assert.equal(facts.importSource?.fileName, name);
  assert.equal(facts.importSource?.rawText, text);
  assert.equal(facts.importSource?.fileModifiedAt, undefined);
  assert.equal(facts.importSource?.pdfAtsPreflight, undefined);
  assert.deepEqual(facts.importSource?.unparsedLines, ["模拟认证"]);
  assert.equal(facts.experiences[0]?.org.zh, "虚构科技公司");
});

test("editing a failed or reviewed paste invalidates the result and switching input or closing discards the draft", async () => {
  await show();
  await click("粘贴简历文本");
  await edit("没有日期的示例");
  await click("使用离线规则解析");
  assert.match(dom.document.querySelector('[role="alert"]')?.textContent ?? "", /起止月份/);
  assert.match(dom.document.body.textContent!, /配置 AI 会关闭导入窗口，之后需重新粘贴正文/);
  await click("编辑文本");
  assert.equal(editor().value, "没有日期的示例");
  await edit(resume);
  await click("继续预览");
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
  await click("使用离线规则解析");
  await click("编辑文本");
  assert.equal(editor().value, resume);
  await edit("新草稿");
  await click("继续预览");
  assert.doesNotMatch(dom.document.body.textContent!, /确认替换简历|虚构科技公司/);
  await click("编辑文本");
  await click("返回文件导入");
  await click("粘贴简历文本");
  assert.equal(editor().value, "");
  await edit(resume);
  await show("zh", false);
  await show();
  await click("粘贴简历文本");
  assert.equal(editor().value, "");
  assert.equal(imports.length, 0);
});

test("a cancelled read cannot replace pasted text and a later file keeps its own metadata", async () => {
  await show();
  let resolve!: (value: string) => void;
  const pending = new File([""], "discarded.txt");
  pending.text = () => new Promise<string>(done => { resolve = done; });
  await chooseFile(pending);
  await click("停止等待，保留已读取内容");
  await click("粘贴简历文本");
  await edit(resume);
  await click("继续预览");
  await act(async () => resolve("过期文件"));
  assert.equal(dom.document.querySelector("pre")?.textContent, resume);
  await click("编辑文本");
  await click("返回文件导入");
  const timestamp = 1_700_000_000_000;
  const fileText = resume.replace("合成样本", "虚构人员");
  const file = new File([fileText], "actual.txt", { lastModified: timestamp });
  await act(async () => {
    const drop = new dom.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
    button("选择简历文件（也可拖放至此）").dispatchEvent(drop);
    assert.ok(drop.defaultPrevented);
  });
  assert.match(dom.document.body.textContent!, /配置 AI 会关闭导入窗口，之后需重新选择文件/);
  await click("使用离线规则解析");
  assert.equal(imports.length, 0);
  await click("确认替换简历并选择下一步");
  assert.equal(imports.length, 1);
  assert.equal(imports[0]!.facts.importSource?.fileModifiedAt, new Date(timestamp).toISOString());
  assert.equal(imports[0]!.text, fileText);
  assert.equal(imports[0]!.name, "actual.txt");
});

const localPhoto = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const externalPhoto = "https://photo.invalid/path.png";
const wrappedPhoto = localPhoto.slice(0, 50) + "\r\n " + localPhoto.slice(50);

test("JSON never renders or restores an external avatar, but retains an embedded local photo", async () => {
  const { parseResumeHeuristicallyWithDiagnostics } = await import("@better-me/core");
  const { factBase } = parseResumeHeuristicallyWithDiagnostics(resume);
  await show();
  for (const avatarUrl of [externalPhoto, "//photo.invalid/relative", "blob:https://photo.invalid/123", "data:image/svg+xml;base64,PHN2Zy8+", localPhoto, wrappedPhoto]) {
    factBase.profile.avatarUrl = avatarUrl;
    await chooseFile(new File([JSON.stringify(factBase)], "synthetic.json"));
    const expected = avatarUrl === localPhoto || avatarUrl === wrappedPhoto ? localPhoto : undefined;
    assert.equal(dom.document.querySelector("img")?.getAttribute("src"), expected);
    assert.equal(dom.document.body.textContent!.includes("已跳过外部图片"), !expected);
    assert.ok(button(expected ? "更换照片" : "上传头像"));
    await click("确认替换简历并选择下一步");
    assert.equal(imports.at(-1)?.facts.profile.avatarUrl, expected);
    await click("重新上传");
  }
});

test("HTML extracts text from inert content and only carries embedded images into offline review", async () => {
  const { extractTextFromFile } = await import("../src/lib/file-parsers.ts");
  const html = `<!doctype html><html><head><title>Not resume content</title></head><body>
    <img src="${externalPhoto}"><img src="relative.jpg"><img src="${wrappedPhoto}">
    <p>${resume.replaceAll("\n", "<br>")}</p><style>not body text</style><script>not body text</script>
  </body></html>`;
  const file = new File([html], "synthetic.html");
  const extracted = await extractTextFromFile(file);
  assert.deepEqual(extracted.detectedAvatars, [localPhoto]);
  assert.equal(extracted.skippedExternalAvatar, true);
  assert.equal(extracted.rawText, resume);
  await show("en");
  await chooseFile(file);
  assert.match(dom.document.body.textContent!, /Skipped external or unsupported images/);
  await click("Parse with offline rules");
  assert.deepEqual([...dom.document.querySelectorAll("img")].map(img => img.getAttribute("src")), [localPhoto, localPhoto]);
  await click("Replace resume and choose next step");
  assert.equal(imports[0]!.facts.profile.avatarUrl, localPhoto);
  assert.equal(imports[0]!.text, resume);
});

test("native Escape cancellation closes only the current cropper, restores focus and preserves the image draft", async t => {
  class FixtureImage {
    width = 100; height = 100; naturalWidth = 100; naturalHeight = 100;
    onload?: () => void;
    set src(value: string) {
      assert.match(value, /^(blob:|data:image\/)/);
      this.onload?.();
    }
  }
  class FixtureReader {
    result = localPhoto;
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  }
  for (const [key, value] of Object.entries({ Image: FixtureImage, FileReader: FixtureReader })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  t.mock.method(dom.HTMLCanvasElement.prototype, "getContext", () => ({ drawImage() {} }));
  t.mock.method(dom.HTMLCanvasElement.prototype, "toDataURL", () => localPhoto);
  await show();
  await chooseFile(new File([Buffer.from(localPhoto.split(",")[1]!, "base64")], "synthetic.png"));
  const parent = dom.document.querySelector("dialog")!;
  for (const label of ["从简历裁剪头像", "裁剪简历识别区域"]) {
    const trigger = button(label);
    await click(label);
    const crop = parent.querySelector("dialog")!;
    assert.ok(crop.open);
    const cancel = new dom.Event("cancel", { cancelable: true });
    await act(async () => { crop.dispatchEvent(cancel); });
    assert.ok(cancel.defaultPrevented);
    assert.equal(parent.querySelector("dialog"), null);
    assert.equal(dom.document.activeElement, trigger);
    assert.ok(parent.open);
    assert.match(parent.textContent!, /synthetic\.png/);
    assert.equal(closeCount, 0);
  }
  await click("裁剪简历识别区域");
  await click("确认识别区域");
  assert.ok(button("恢复整张图片识别"));
  await click("从简历裁剪头像");
  await click("确认选取此头像");
  assert.ok(button("更换照片"));
  assert.equal(imports.length, 0);
  await act(async () => { parent.dispatchEvent(new dom.Event("cancel", { cancelable: true })); });
  assert.equal(closeCount, 1);
});

test("an explicitly requested model result cannot turn its avatar URL into a preview or saved photo", async t => {
  const { parseResumeHeuristicallyWithDiagnostics } = await import("@better-me/core");
  const { factBase } = parseResumeHeuristicallyWithDiagnostics(resume);
  factBase.profile.avatarUrl = externalPhoto;
  const model = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://model.invalid/v1/chat/completions");
    return Response.json({ choices: [{ message: { content: JSON.stringify(factBase) } }] });
  });
  await show("zh", true, "synthetic-key");
  await click("粘贴简历文本");
  await edit(resume);
  await click("继续预览");
  assert.equal(model.mock.callCount(), 0);
  await click("开始 AI 智能解析");
  assert.match(dom.document.body.textContent!, /模型提供的头像链接会被跳过/);
  assert.equal(dom.document.querySelector("img"), null);
  assert.equal(imports.length, 0);
  await click("确认替换简历并选择下一步");
  assert.equal(imports[0]!.facts.profile.avatarUrl, undefined);
  assert.equal(model.mock.callCount(), 1);
});
