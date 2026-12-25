import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/build/**",
      "**/release/**",
      "**/node_modules/**",
      "server/data/**",
      // 根目录 data 下也有运行期产物（Remotion 临时目录、任务缓存），不是源码
      "data/**",
      "desktop/assets/**",
      // 渲染期临时目录：Remotion 的 webpack 产物与 Chrome profile，不是源码
      "**/.tmp-*/**",
      // 根目录下的 .tmp-* 临时脚本 / 截图（同 .gitignore 的 .tmp-*，不是源码）
      ".tmp-*",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["server/**/*.ts", "desktop/src/**/*.ts", "**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["web/src/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { "react-hooks": reactHooks },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
);
