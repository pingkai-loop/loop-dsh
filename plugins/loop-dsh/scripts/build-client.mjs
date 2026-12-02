import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// DSH 0.2.3 client modules use the public closure-factory loader. React is
// resolved from its shared module table; bundling a second React breaks hooks.
const root = new URL("../", import.meta.url);
const clientSource = await readFile(new URL("src/client.ts", root), "utf8");
// One shared pure URL helper is used by the server-side reference codec too.
// Inline this explicit browser-safe dependency; React remains host-owned.
const linksSource = await readFile(new URL("src/resource-links.ts", root), "utf8");
const catalogSource = (await readFile(new URL("src/catalog.ts", root), "utf8"))
  .replace(/^import \{ loopReferenceUrl \} from "\.\/resource-links\.js";\n/m, "");
const navigationSource = await readFile(new URL("src/navigation.ts", root), "utf8");
const panelSessionSource = await readFile(new URL("src/panel-session.ts", root), "utf8");
const source = panelSessionSource + "\n" + linksSource + "\n" + catalogSource + "\n" + navigationSource + "\n" + clientSource
  .replace(/^import \{[\s\S]*?\} from "\.\/catalog\.js";\n/m, "")
  .replace(/^import \{ loopPages, loopPanelId, loopPageUrl, loopPageFrameName \} from "\.\/navigation\.js";\n/m, "")
  .replace('import { PanelSession } from "./panel-session.js";', "")
  .replace(/^import type \{ LoopPage \} from "\.\/navigation\.js";\n/m, "")
  .replace(/^import \{ loopReferenceUrl, loopReferenceRule, parseLoopReferenceUrl \} from "\.\/resource-links\.js";\n/m, "")
  .replace(/^export \{ loopReferenceUrl \} from "\.\/resource-links\.js";\n/m, "");
const sourceFile = ts.createSourceFile("client.ts", source, ts.ScriptTarget.ES2022, true);
for (const statement of sourceFile.statements) {
  if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly &&
      statement.moduleSpecifier.text !== "react") {
    throw new Error("Client imports must be bundled explicitly: " + statement.moduleSpecifier.text);
  }
}
const { outputText, diagnostics } = ts.transpileModule(source, {
  fileName: fileURLToPath(new URL("src/client.ts", root)),
  reportDiagnostics: true,
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
    sourceMap: false,
  },
});
if (diagnostics?.some((item) => item.category === ts.DiagnosticCategory.Error)) {
  throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => process.cwd(), getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
  }));
}
await writeFile(new URL("dist/client.js", root),
  'window.__ModuleLoader__.load({ id: "@pingkai/loop-dsh", factory: (require) => {\n' +
  'var module = { exports: {} }; var exports = module.exports;\n' + outputText +
  '\nreturn module.exports; } });\n');
