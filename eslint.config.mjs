import js from "@eslint/js";
import ts from "typescript-eslint";

export default [
  { ignores: ["**/.next/**", "**/dist/**", "**/next-env.d.ts"] },
  { files: ["**/*.{ts,tsx}"], extends: [js.configs.recommended, ...ts.configs.recommended] },
].flatMap(config => config.extends ? config.extends.map(base => ({ ...base, files: config.files })) : [config]);
