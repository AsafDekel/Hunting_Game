// Catches names that do not exist (a removed function still called somewhere) — node --check does not.
// Run from the repo root: (cd tools/lint && npm i --no-save eslint@9 globals@15 stylelint@16) && tools/lint/node_modules/.bin/eslint -c tools/lint/eslint.config.mjs js && tools/lint/node_modules/.bin/stylelint --config tools/lint/stylelint.json style.css
import globals from "globals";
export default [{
  files: ["**/*.js"],
  languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.browser, ...globals.worker } },
  rules: { "no-undef": "error" }
}];
